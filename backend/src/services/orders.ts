import type { PoolClient } from 'pg';
import { normalizeAllergens } from '../auth/allergens.js';
import { pool } from '../db/pool.js';
import { dishAllowedForDiet, hasAllergenConflict, type Diet } from '../guardrails/dish.js';
import { env } from '../config/env.js';
import { travelMinutes } from './eta.js';

type CartRecord = {
  id: string;
  restaurant_id: string | null;
  version: number;
  extra_allergens: string[];
};

type ProfileRecord = {
  address: string;
  city: string;
  lat: number | null;
  lng: number | null;
  diet: Diet;
  allergens: string[];
  budget: string;
};

type CartLine = {
  dish_id: string;
  restaurant_id: string;
  restaurant_city: string;
  restaurant_is_open: boolean;
  restaurant_lat: number;
  restaurant_lng: number;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  allergens: string[];
  price: string;
  quantity: number;
  prep_minutes: number;
};

type PreviewSnapshot = {
  restaurant_id: string;
  address: string;
  total: number;
  eta_minutes: number;
  eta_is_approximate: boolean;
  items: Array<{
    dish_id: string;
    name: string;
    unit_price: number;
    quantity: number;
  }>;
};

type OrderRuleErrorCode =
  | 'EMPTY_CART'
  | 'RESTAURANT_CLOSED'
  | 'RESTAURANT_UNAVAILABLE'
  | 'DIFFERENT_RESTAURANT'
  | 'DIET_CONFLICT'
  | 'ALLERGEN_CONFLICT'
  | 'BUDGET_EXCEEDED'
  | 'CONFIRMATION_INVALID'
  | 'CONFIRMATION_EXPIRED'
  | 'CART_CHANGED'
  | 'RECONFIRM_REQUIRED'
  | 'NOT_FOUND'
  | 'NOT_CANCELLABLE';

export class OrderRuleError extends Error {
  constructor(
    readonly status: number,
    readonly code: OrderRuleErrorCode,
    readonly details?: Record<string, unknown>,
  ) {
    super(code);
  }
}

async function withTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('begin');
    transactionStarted = true;
    const result = await work(client);
    await client.query('commit');
    transactionStarted = false;
    return result;
  } catch (error) {
    if (transactionStarted) await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

async function lockCart(client: PoolClient, userId: string): Promise<CartRecord> {
  const { rows } = await client.query<CartRecord>(
    'select id, restaurant_id, version, extra_allergens from carts where user_id = $1 for update',
    [userId],
  );
  if (!rows[0]) throw new OrderRuleError(409, 'EMPTY_CART');
  return rows[0];
}

async function lockProfile(client: PoolClient, userId: string): Promise<ProfileRecord> {
  const { rows } = await client.query<ProfileRecord>(
    'select address, city, lat, lng, diet, allergens, budget::text as budget from users where id = $1 for share',
    [userId],
  );
  if (!rows[0]) throw new OrderRuleError(404, 'CONFIRMATION_INVALID');
  return rows[0];
}

async function validateCart(
  client: PoolClient,
  cart: CartRecord,
  profile: ProfileRecord,
): Promise<{ items: CartLine[]; total: number; restaurantId: string }> {
  const { rows } = await client.query<CartLine>(
    `select
       ci.dish_id,
       d.restaurant_id,
       r.city as restaurant_city,
       r.is_open as restaurant_is_open,
       r.lat as restaurant_lat,
       r.lng as restaurant_lng,
       d.name,
       d.veg_type,
       d.jain_friendly,
       d.allergens,
       d.price::text as price,
       ci.quantity,
       d.prep_minutes
     from cart_items ci
     join dishes d on d.id = ci.dish_id
     join restaurants r on r.id = d.restaurant_id
     where ci.cart_id = $1
     order by ci.dish_id
     for share of d, r`,
    [cart.id],
  );

  if (rows.length === 0) throw new OrderRuleError(409, 'EMPTY_CART');

  const restaurantIds = new Set(rows.map((item) => item.restaurant_id));
  if (
    !cart.restaurant_id ||
    restaurantIds.size !== 1 ||
    restaurantIds.values().next().value !== cart.restaurant_id
  ) {
    throw new OrderRuleError(409, 'DIFFERENT_RESTAURANT');
  }

  const restrictions = [...profile.allergens, ...cart.extra_allergens];
  let totalCents = 0;
  for (const item of rows) {
    if (!item.restaurant_is_open) throw new OrderRuleError(409, 'RESTAURANT_CLOSED');
    if (item.restaurant_city.toLowerCase() !== profile.city.toLowerCase()) {
      throw new OrderRuleError(409, 'RESTAURANT_UNAVAILABLE');
    }
    if (!dishAllowedForDiet(profile.diet, item)) {
      throw new OrderRuleError(409, 'DIET_CONFLICT');
    }
    if (hasAllergenConflict(restrictions, item.allergens)) {
      throw new OrderRuleError(409, 'ALLERGEN_CONFLICT');
    }
    totalCents += Math.round(Number(item.price) * 100) * item.quantity;
  }

  return { items: rows, total: totalCents / 100, restaurantId: cart.restaurant_id };
}

async function calculateEta(
  client: PoolClient,
  profile: ProfileRecord,
  items: CartLine[],
): Promise<{ etaMinutes: number; approximate: boolean }> {
  let userLatitude = profile.lat;
  let userLongitude = profile.lng;
  let approximate = false;

  if (userLatitude === null || userLongitude === null) {
    const { rows } = await client.query<{ lat: number | null; lng: number | null }>(
      `select avg(lat) as lat, avg(lng) as lng
       from restaurants where lower(city) = lower($1)`,
      [profile.city],
    );
    userLatitude = rows[0]?.lat ?? items[0].restaurant_lat;
    userLongitude = rows[0]?.lng ?? items[0].restaurant_lng;
    approximate = true;
  }

  const restaurantTravelMinutes = travelMinutes(
      userLatitude,
      userLongitude,
      items[0].restaurant_lat,
      items[0].restaurant_lng,
  );
  const prepMinutes = Math.max(...items.map((item) => item.prep_minutes));
  return { etaMinutes: Math.max(1, prepMinutes + restaurantTravelMinutes), approximate };
}

function cents(value: number | string): number {
  return Math.round(Number(value) * 100);
}

async function createPreview(
  client: PoolClient,
  userId: string,
  cart: CartRecord,
  profile: ProfileRecord,
  data: { items: CartLine[]; total: number; restaurantId: string },
  maxTotal: number,
  level: 1 | 2,
): Promise<{
  confirmation_id: string;
  expires_at: Date;
  items: PreviewSnapshot['items'];
  total: number;
  max_total: number;
  address: string;
  eta_minutes: number;
  eta_is_approximate: boolean;
  requires_reconfirmation: boolean;
}> {
  const eta = await calculateEta(client, profile, data.items);
  const snapshot: PreviewSnapshot = {
    restaurant_id: data.restaurantId,
    address: profile.address,
    total: data.total,
    eta_minutes: eta.etaMinutes,
    eta_is_approximate: eta.approximate,
    items: data.items.map((item) => ({
      dish_id: item.dish_id,
      name: item.name,
      unit_price: Number(item.price),
      quantity: item.quantity,
    })),
  };
  const { rows } = await client.query<{ confirmation_id: string; expires_at: Date }>(
    `insert into order_previews
       (user_id, cart_id, cart_version, snapshot, total, max_total, level, expires_at)
     values ($1, $2, $3, $4::jsonb, $5, $6, $7, now() + interval '5 minutes')
     returning confirmation_id, expires_at`,
    [userId, cart.id, cart.version, JSON.stringify(snapshot), data.total, maxTotal, level],
  );

  return {
    confirmation_id: rows[0].confirmation_id,
    expires_at: rows[0].expires_at,
    items: snapshot.items,
    total: snapshot.total,
    max_total: maxTotal,
    address: snapshot.address,
    eta_minutes: snapshot.eta_minutes,
    eta_is_approximate: snapshot.eta_is_approximate,
    requires_reconfirmation: data.total > 2000 && level === 1,
  };
}

type PreviewResult = Awaited<ReturnType<typeof createPreview>>;

export async function createOrderPreviewForUser(
  userId: string,
  maxTotal?: number,
): Promise<PreviewResult> {
  return withTransaction(async (client) => {
    const cart = await lockCart(client, userId);
    const profile = await lockProfile(client, userId);
    const cartData = await validateCart(client, cart, profile);
    const totalLimit = maxTotal ?? Number(profile.budget);
    if (cartData.total > totalLimit) {
      throw new OrderRuleError(409, 'BUDGET_EXCEEDED', {
        total: cartData.total,
        max_total: totalLimit,
      });
    }
    return createPreview(client, userId, cart, profile, cartData, totalLimit, 1);
  });
}

export async function getPendingOrderPreviewForUser(userId: string) {
  const { rows } = await pool.query<{
    confirmation_id: string;
    expires_at: Date;
    snapshot: PreviewSnapshot;
    total: string;
    max_total: string;
    level: 1 | 2;
  }>(
    `select p.confirmation_id, p.expires_at, p.snapshot, p.total::text as total,
            p.max_total::text as max_total, p.level
     from order_previews p
     join carts c on c.id = p.cart_id
     where p.user_id = $1
       and p.consumed_at is null
       and p.expires_at > now()
       and p.cart_version = c.version
     order by p.created_at desc
     limit 1`,
    [userId],
  );
  const preview = rows[0];
  if (!preview) return null;

  return {
    confirmation_id: preview.confirmation_id,
    expires_at: preview.expires_at,
    ...preview.snapshot,
    max_total: Number(preview.max_total),
    total: Number(preview.total),
    requires_reconfirmation: Number(preview.total) > 2000 && preview.level === 1,
  };
}

type PreviewRow = {
  confirmation_id: string;
  user_id: string;
  cart_id: string;
  cart_version: number;
  snapshot: PreviewSnapshot;
  total: string;
  max_total: string;
  level: 1 | 2;
  expired: boolean;
  consumed_at: Date | null;
};

type OrderRow = {
  id: string;
  restaurant_id: string;
  total: string;
  address: string;
  eta_minutes: number;
  placed_at: Date;
  cancelled_at: Date | null;
  items: Array<{
    dish_id: string;
    name: string;
    unit_price: number | string;
    quantity: number;
  }>;
};

type OrderStatus = 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';

function orderStatus(order: Pick<OrderRow, 'placed_at' | 'cancelled_at' | 'eta_minutes'>): {
  status: OrderStatus;
  eta_minutes_remaining: number;
} {
  if (order.cancelled_at) return { status: 'CANCELLED', eta_minutes_remaining: 0 };

  const elapsedSeconds = Math.max(0, (Date.now() - order.placed_at.getTime()) / 1000);
  const elapsedShare =
    (elapsedSeconds * env.SIM_SPEED) / (order.eta_minutes * 60);
  let status: OrderStatus;
  if (elapsedShare < 0.1) status = 'PLACED';
  else if (elapsedShare < 0.2) status = 'ACCEPTED';
  else if (elapsedShare < 0.6) status = 'PREPARING';
  else if (elapsedShare < 1) status = 'OUT_FOR_DELIVERY';
  else status = 'DELIVERED';

  return {
    status,
    eta_minutes_remaining: Math.max(
      0,
      Math.ceil(order.eta_minutes - (elapsedSeconds * env.SIM_SPEED) / 60),
    ),
  };
}

function presentOrder(order: OrderRow) {
  return {
    id: order.id,
    restaurant_id: order.restaurant_id,
    total: Number(order.total),
    address: order.address,
    eta_minutes: order.eta_minutes,
    placed_at: order.placed_at,
    items: order.items.map((item) => ({
      ...item,
      unit_price: Number(item.unit_price),
    })),
    ...orderStatus(order),
  };
}

type PlaceOrderResult =
  | { reconfirm: PreviewResult }
  | { order_id: string; status: 'PLACED'; total: number; eta_minutes: number };

export async function placeOrderForUser(
  userId: string,
  confirmationId: string,
): Promise<PlaceOrderResult> {
  return withTransaction(async (client) => {
    const cart = await lockCart(client, userId);
    const { rows: previewRows } = await client.query<PreviewRow>(
      `select p.*, (p.expires_at <= now()) as expired
       from order_previews p
       where p.confirmation_id = $1 and p.user_id = $2
       for update`,
      [confirmationId, userId],
    );
    const preview = previewRows[0];
    if (!preview || preview.consumed_at) {
      throw new OrderRuleError(409, 'CONFIRMATION_INVALID');
    }
    if (preview.expired) throw new OrderRuleError(409, 'CONFIRMATION_EXPIRED');
    if (preview.cart_id !== cart.id || preview.cart_version !== cart.version) {
      throw new OrderRuleError(409, 'CART_CHANGED');
    }

    const profile = await lockProfile(client, userId);
    const cartData = await validateCart(client, cart, profile);
    if (cents(cartData.total) !== cents(preview.total)) {
      throw new OrderRuleError(409, 'CART_CHANGED');
    }
    if (cartData.total > Number(preview.max_total)) {
      throw new OrderRuleError(409, 'BUDGET_EXCEEDED', {
        total: cartData.total,
        max_total: Number(preview.max_total),
      });
    }

    await client.query(
      'update order_previews set consumed_at = now() where confirmation_id = $1',
      [preview.confirmation_id],
    );

    if (cartData.total > 2000 && preview.level === 1) {
      const secondPreview = await createPreview(
        client,
        userId,
        cart,
        profile,
        cartData,
        Number(preview.max_total),
        2,
      );
      return { reconfirm: secondPreview };
    }

    const snapshot = preview.snapshot;
    const { rows: orderRows } = await client.query<{ id: string }>(
      `insert into orders
         (user_id, restaurant_id, confirmation_id, total, address, eta_minutes)
       values ($1, $2, $3, $4, $5, $6)
       returning id`,
      [
        userId,
        cartData.restaurantId,
        preview.confirmation_id,
        cartData.total,
        snapshot.address,
        snapshot.eta_minutes,
      ],
    );
    const orderId = orderRows[0].id;

    for (const item of cartData.items) {
      await client.query(
        `insert into order_items (order_id, dish_id, name, unit_price, quantity)
         values ($1, $2, $3, $4, $5)`,
        [orderId, item.dish_id, item.name, item.price, item.quantity],
      );
    }

    await client.query('delete from cart_items where cart_id = $1', [cart.id]);
    await client.query(
      `update carts
       set restaurant_id = null, extra_allergens = '{}',
           version = version + 1, updated_at = now()
       where id = $1`,
      [cart.id],
    );

    return {
      order_id: orderId,
      status: 'PLACED',
      total: cartData.total,
      eta_minutes: snapshot.eta_minutes,
    };
  });
}

export async function trackOrderForUser(userId: string, orderId: string) {
  const { rows } = await pool.query<Pick<OrderRow, 'id' | 'placed_at' | 'cancelled_at' | 'eta_minutes'>>(
    `select id, placed_at, cancelled_at, eta_minutes
     from orders where id = $1 and user_id = $2`,
    [orderId, userId],
  );
  const order = rows[0];
  if (!order) throw new OrderRuleError(404, 'NOT_FOUND');
  return { order_id: order.id, ...orderStatus(order) };
}

export async function cancelOrderForUser(userId: string, orderId: string) {
  return withTransaction(async (client) => {
    const { rows } = await client.query<
      Pick<OrderRow, 'id' | 'placed_at' | 'cancelled_at' | 'eta_minutes'>
    >(
      `select id, placed_at, cancelled_at, eta_minutes
       from orders where id = $1 and user_id = $2
       for update`,
      [orderId, userId],
    );
    const order = rows[0];
    if (!order) throw new OrderRuleError(404, 'NOT_FOUND');
    const { status } = orderStatus(order);
    if (status !== 'PLACED' && status !== 'ACCEPTED') {
      throw new OrderRuleError(409, 'NOT_CANCELLABLE');
    }

    const updated = await client.query<{ id: string }>(
      `update orders set cancelled_at = now()
       where id = $1 and user_id = $2 and cancelled_at is null
       returning id`,
      [orderId, userId],
    );
    if (!updated.rows[0]) throw new OrderRuleError(409, 'NOT_CANCELLABLE');
    return { order_id: orderId, status: 'CANCELLED' as const };
  });
}

const orderSelect = `
  select o.id, o.restaurant_id, o.total::text as total, o.address,
         o.eta_minutes, o.placed_at, o.cancelled_at,
         coalesce(
           json_agg(json_build_object(
             'dish_id', oi.dish_id,
             'name', oi.name,
             'unit_price', oi.unit_price,
             'quantity', oi.quantity
           ) order by oi.dish_id) filter (where oi.dish_id is not null),
           '[]'::json
         ) as items
  from orders o
  left join order_items oi on oi.order_id = o.id`;

export async function listOrdersForUser(userId: string) {
  const { rows } = await pool.query<OrderRow>(
    `${orderSelect}
     where o.user_id = $1
     group by o.id
     order by o.placed_at desc`,
    [userId],
  );
  return rows.map(presentOrder);
}

export async function getOrderForUser(userId: string, orderId: string) {
  const { rows } = await pool.query<OrderRow>(
    `${orderSelect}
     where o.user_id = $1 and o.id = $2
     group by o.id`,
    [userId, orderId],
  );
  return rows[0] ? presentOrder(rows[0]) : null;
}
