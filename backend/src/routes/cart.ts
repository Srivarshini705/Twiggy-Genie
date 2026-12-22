import { Router, type Request, type Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { normalizeAllergens } from '../auth/allergens.js';
import { authenticatedUserId, requireAuth } from '../auth/requireAuth.js';
import { pool } from '../db/pool.js';
import { dishAllowedForDiet, hasAllergenConflict, type Diet } from '../guardrails/dish.js';

const emptyObjectSchema = z.object({}).strict();
const addItemSchema = z
  .object({
    dish_id: z.string().trim().min(1).max(100),
    quantity: z.number().int().min(1).max(20),
  })
  .strict();
const updateItemSchema = z
  .object({
    quantity: z.number().int().min(1).max(20),
  })
  .strict();
const itemIdSchema = z.object({ id: z.string().trim().min(1).max(100) }).strict();

type CartRow = {
  id: string;
  restaurant_id: string | null;
  version: number;
  extra_allergens?: string[];
  restaurant_name: string | null;
  restaurant_cuisine: string | null;
  restaurant_is_open: boolean | null;
};

type CartItemRow = {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: string;
};

type CartView = {
  restaurant: { id: string; name: string; cuisine: string; is_open: boolean } | null;
  items: Array<{
    dish_id: string;
    name: string;
    quantity: number;
    unit_price: number;
    subtotal: number;
  }>;
  total: number;
  version: number;
};

type UserRestrictions = {
  city: string;
  diet: Diet;
  allergens: string[];
};

type DishRow = {
  id: string;
  restaurant_id: string;
  restaurant_city: string;
  restaurant_is_open: boolean;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  allergens: string[];
};

export class CartRuleError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

function parseInput<T extends z.ZodTypeAny>(
  schema: T,
  value: unknown,
  res: Response,
  label: string,
): z.infer<T> | undefined {
  const result = schema.safeParse(value);
  if (!result.success) {
    res.status(400).json({ error: `Invalid ${label}`, details: result.error.flatten() });
    return undefined;
  }
  return result.data;
}

function hasNoQuery(req: Request, res: Response): boolean {
  return parseInput(emptyObjectSchema, req.query, res, 'query parameters') !== undefined;
}

function hasNoBody(req: Request, res: Response): boolean {
  return parseInput(emptyObjectSchema, req.body ?? {}, res, 'request body') !== undefined;
}

function emptyCart(): CartView {
  return { restaurant: null, items: [], total: 0, version: 0 };
}

async function loadCart(client: PoolClient, userId: string): Promise<CartView> {
  const cartResult = await client.query<CartRow>(
    `select
       c.id,
       c.restaurant_id,
       c.version,
       r.name as restaurant_name,
       r.cuisine as restaurant_cuisine,
       r.is_open as restaurant_is_open
     from carts c
     left join restaurants r on r.id = c.restaurant_id
     where c.user_id = $1`,
    [userId],
  );
  const cart = cartResult.rows[0];
  if (!cart) return emptyCart();

  const itemResult = await client.query<CartItemRow>(
    `select ci.dish_id, d.name, ci.quantity, d.price::text as unit_price
     from cart_items ci
     join dishes d on d.id = ci.dish_id
     where ci.cart_id = $1
     order by ci.dish_id`,
    [cart.id],
  );
  const items = itemResult.rows.map((item) => {
    const unitPrice = Number(item.unit_price);
    return {
      dish_id: item.dish_id,
      name: item.name,
      quantity: item.quantity,
      unit_price: unitPrice,
      subtotal: Math.round(unitPrice * item.quantity * 100) / 100,
    };
  });
  const total = Math.round(items.reduce((sum, item) => sum + item.subtotal, 0) * 100) / 100;

  return {
    restaurant:
      cart.restaurant_id === null
        ? null
        : {
            id: cart.restaurant_id,
            name: cart.restaurant_name ?? '',
            cuisine: cart.restaurant_cuisine ?? '',
            is_open: cart.restaurant_is_open ?? false,
          },
    items,
    total,
    version: cart.version,
  };
}

async function mutateCart(mutation: (client: PoolClient) => Promise<CartView>): Promise<CartView> {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('begin');
    transactionStarted = true;
    const cart = await mutation(client);
    await client.query('commit');
    transactionStarted = false;
    return cart;
  } catch (error) {
    if (transactionStarted) await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

async function respondWithCart(
  res: Response,
  operation: () => Promise<CartView>,
): Promise<void> {
  try {
    res.json({ cart: await operation() });
  } catch (error) {
    if (error instanceof CartRuleError) {
      res.status(error.status).json({ error: error.code });
      return;
    }
    throw error;
  }
}

async function getOrCreateLockedCart(client: PoolClient, userId: string): Promise<CartRow> {
  await client.query(
    'insert into carts (user_id) values ($1) on conflict (user_id) do nothing',
    [userId],
  );
  const { rows } = await client.query<CartRow>(
    'select id, restaurant_id, version, extra_allergens, null as restaurant_name, null as restaurant_cuisine, null as restaurant_is_open from carts where user_id = $1 for update',
    [userId],
  );
  if (!rows[0]) throw new CartRuleError(404, 'PROFILE_NOT_FOUND');
  return rows[0];
}

async function getUserRestrictions(
  client: PoolClient,
  userId: string,
): Promise<UserRestrictions> {
  const { rows } = await client.query<UserRestrictions>(
    'select city, diet, allergens from users where id = $1 for share',
    [userId],
  );
  if (!rows[0]) throw new CartRuleError(404, 'PROFILE_NOT_FOUND');
  return rows[0];
}

async function getDish(client: PoolClient, dishId: string): Promise<DishRow> {
  const { rows } = await client.query<DishRow>(
    `select
       d.id,
       d.restaurant_id,
       r.city as restaurant_city,
       r.is_open as restaurant_is_open,
       d.veg_type,
       d.jain_friendly,
       d.allergens
     from dishes d
     join restaurants r on r.id = d.restaurant_id
     where d.id = $1
     for share of d, r`,
    [dishId],
  );
  if (!rows[0]) throw new CartRuleError(404, 'NOT_FOUND');
  return rows[0];
}

async function getLockedCartByUser(client: PoolClient, userId: string): Promise<CartRow> {
  const { rows } = await client.query<CartRow>(
    `select c.id, c.restaurant_id, c.version, c.extra_allergens, null as restaurant_name,
            null as restaurant_cuisine, null as restaurant_is_open
     from carts c where c.user_id = $1 for update`,
    [userId],
  );
  if (!rows[0]) throw new CartRuleError(404, 'CART_NOT_FOUND');
  return rows[0];
}

async function bumpCartVersion(client: PoolClient, cartId: string): Promise<void> {
  await client.query(
    'update carts set version = version + 1, updated_at = now() where id = $1',
    [cartId],
  );
}

export async function getCartForUser(userId: string): Promise<CartView> {
  const client = await pool.connect();
  try {
    return await loadCart(client, userId);
  } finally {
    client.release();
  }
}

export async function addCartItemForUser(
  userId: string,
  input: { dish_id: string; quantity: number },
  addedAllergens: string[] = [],
): Promise<CartView> {
  const normalizedAddedAllergens = normalizeAllergens(addedAllergens);
  return mutateCart(async (client) => {
    const profile = await getUserRestrictions(client, userId);
    const dish = await getDish(client, input.dish_id);

    if (!dish.restaurant_is_open) throw new CartRuleError(409, 'RESTAURANT_CLOSED');
    if (dish.restaurant_city.toLowerCase() !== profile.city.toLowerCase()) {
      throw new CartRuleError(409, 'RESTAURANT_UNAVAILABLE');
    }
    if (!dishAllowedForDiet(profile.diet, dish)) throw new CartRuleError(409, 'DIET_CONFLICT');

    const cart = await getOrCreateLockedCart(client, userId);
    const extraAllergens = normalizeAllergens([
      ...(cart.extra_allergens ?? []),
      ...normalizedAddedAllergens,
    ]);
    if (hasAllergenConflict([...profile.allergens, ...extraAllergens], dish.allergens)) {
      throw new CartRuleError(409, 'ALLERGEN_CONFLICT');
    }
    if (cart.restaurant_id && cart.restaurant_id !== dish.restaurant_id) {
      throw new CartRuleError(409, 'DIFFERENT_RESTAURANT');
    }

    const { rows } = await client.query<{ quantity: number }>(
      'select quantity from cart_items where cart_id = $1 and dish_id = $2 for update',
      [cart.id, dish.id],
    );
    const nextQuantity = (rows[0]?.quantity ?? 0) + input.quantity;
    if (nextQuantity > 20) throw new CartRuleError(400, 'QUANTITY_LIMIT');

    if (rows[0]) {
      await client.query(
        'update cart_items set quantity = $1 where cart_id = $2 and dish_id = $3',
        [nextQuantity, cart.id, dish.id],
      );
    } else {
      await client.query(
        'insert into cart_items (cart_id, dish_id, quantity) values ($1, $2, $3)',
        [cart.id, dish.id, input.quantity],
      );
    }

    await client.query(
      `update carts
       set restaurant_id = $1, extra_allergens = $2,
           version = version + 1, updated_at = now()
       where id = $3`,
      [dish.restaurant_id, extraAllergens, cart.id],
    );
    return loadCart(client, userId);
  });
}

export async function setCartItemQuantityForUser(
  userId: string,
  dishId: string,
  quantity: number,
): Promise<CartView> {
  return mutateCart(async (client) => {
    const cart = await getLockedCartByUser(client, userId);
    const profile = await getUserRestrictions(client, userId);
    const dish = await getDish(client, dishId);
    if (!dish.restaurant_is_open) throw new CartRuleError(409, 'RESTAURANT_CLOSED');
    if (dish.restaurant_city.toLowerCase() !== profile.city.toLowerCase()) {
      throw new CartRuleError(409, 'RESTAURANT_UNAVAILABLE');
    }
    if (!dishAllowedForDiet(profile.diet, dish)) throw new CartRuleError(409, 'DIET_CONFLICT');
    if (
      hasAllergenConflict(
        [...profile.allergens, ...(cart.extra_allergens ?? [])],
        dish.allergens,
      )
    ) {
      throw new CartRuleError(409, 'ALLERGEN_CONFLICT');
    }

    const { rows } = await client.query<{ dish_id: string }>(
      `update cart_items set quantity = $1
       where cart_id = $2 and dish_id = $3
       returning dish_id`,
      [quantity, cart.id, dishId],
    );
    if (!rows[0]) throw new CartRuleError(404, 'CART_ITEM_NOT_FOUND');

    await bumpCartVersion(client, cart.id);
    return loadCart(client, userId);
  });
}

const router = Router();

router.get('/', requireAuth, async (req, res) => {
  if (!hasNoQuery(req, res)) return;
  const cart = await getCartForUser(authenticatedUserId(req));
  res.json({ cart });
});

router.post('/items', requireAuth, async (req, res) => {
  if (!hasNoQuery(req, res)) return;
  const input = parseInput(addItemSchema, req.body, res, 'request body');
  if (!input) return;
  const userId = authenticatedUserId(req);
  await respondWithCart(res, () => addCartItemForUser(userId, input));
});

router.patch('/items/:id', requireAuth, async (req, res) => {
  if (!hasNoQuery(req, res)) return;
  const params = parseInput(itemIdSchema, req.params, res, 'item id');
  if (!params) return;
  const input = parseInput(updateItemSchema, req.body, res, 'request body');
  if (!input) return;
  const userId = authenticatedUserId(req);
  await respondWithCart(res, () => setCartItemQuantityForUser(userId, params.id, input.quantity));
});

router.delete('/items/:id', requireAuth, async (req, res) => {
  if (!hasNoQuery(req, res)) return;
  const params = parseInput(itemIdSchema, req.params, res, 'item id');
  if (!params) return;
  if (!hasNoBody(req, res)) return;
  const userId = authenticatedUserId(req);

  await respondWithCart(res, () => mutateCart(async (client) => {
    const cart = await getLockedCartByUser(client, userId);
    const { rows } = await client.query<{ dish_id: string }>(
      'delete from cart_items where cart_id = $1 and dish_id = $2 returning dish_id',
      [cart.id, params.id],
    );
    if (!rows[0]) throw new CartRuleError(404, 'CART_ITEM_NOT_FOUND');

    const { rows: remainingItems } = await client.query(
      'select 1 from cart_items where cart_id = $1 limit 1',
      [cart.id],
    );
    if (remainingItems.length === 0) {
      await client.query(
        `update carts
         set restaurant_id = null, extra_allergens = '{}',
             version = version + 1, updated_at = now()
         where id = $1`,
        [cart.id],
      );
    } else {
      await bumpCartVersion(client, cart.id);
    }
    return loadCart(client, userId);
  }));
});

router.delete('/', requireAuth, async (req, res) => {
  if (!hasNoQuery(req, res) || !hasNoBody(req, res)) return;
  const userId = authenticatedUserId(req);

  await respondWithCart(res, () => mutateCart(async (client) => {
    const { rows } = await client.query<CartRow>(
      `select c.id, c.restaurant_id, c.version, null as restaurant_name,
              null as restaurant_cuisine, null as restaurant_is_open
       from carts c where c.user_id = $1 for update`,
      [userId],
    );
    const cart = rows[0];
    if (!cart) return emptyCart();

    await client.query('delete from cart_items where cart_id = $1', [cart.id]);
    await client.query(
      `update carts
       set restaurant_id = null, extra_allergens = '{}',
           version = version + 1, updated_at = now()
       where id = $1`,
      [cart.id],
    );
    return loadCart(client, userId);
  }));
});

export default router;
