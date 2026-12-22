import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { normalizeAllergens } from '../auth/allergens.js';
import { authenticatedUserId, requireAuth } from '../auth/requireAuth.js';
import { pool } from '../db/pool.js';
import { dishAllowedForDiet, hasAllergenConflict, type Diet } from '../guardrails/dish.js';

const restaurantSearchSchema = z
  .object({
    cuisine: z.string().trim().min(1).max(80).optional(),
    is_open: z
      .enum(['true', 'false'])
      .optional()
      .transform((value) => value === undefined || value === 'true'),
    query: z.string().trim().min(1).max(100).optional(),
  })
  .strict();

const numericQuery = z
  .string()
  .regex(/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/)
  .transform(Number)
  .pipe(z.number().finite().nonnegative());
const spiceQuery = z
  .string()
  .regex(/^\d+$/)
  .transform(Number)
  .pipe(z.number().int().min(0).max(5));

const menuQuerySchema = z
  .object({
    max_price: numericQuery.optional(),
    max_spice: spiceQuery.optional(),
  })
  .strict();

type MenuRow = {
  user_diet: Diet;
  user_allergens: string[];
  restaurant_id: string;
  restaurant_name: string;
  restaurant_cuisine: string;
  restaurant_is_open: boolean;
  dish_id: string | null;
  dish_name: string | null;
  veg_type: 'veg' | 'egg' | 'nonveg' | null;
  jain_friendly: boolean | null;
  spice_level: number | null;
  allergens: string[] | null;
  price: string | null;
  prep_minutes: number | null;
  rating: string | null;
};

function parseQuery<T extends z.ZodTypeAny>(
  schema: T,
  req: Request,
  res: Response,
): z.infer<T> | undefined {
  const result = schema.safeParse(req.query);
  if (!result.success) {
    res.status(400).json({ error: 'Invalid query parameters', details: result.error.flatten() });
    return undefined;
  }
  return result.data;
}

const router = Router();

router.get('/', requireAuth, async (req, res) => {
  const filters = parseQuery(restaurantSearchSchema, req, res);
  if (!filters) return;

  const { rows } = await pool.query(
    `select r.id, r.name, r.city, r.cuisine, r.rating, r.is_open, r.price_band, r.open_hours
     from users u
     join restaurants r on lower(r.city) = lower(u.city)
     where u.id = $1
       and r.is_open = $2
       and ($3::text is null or lower(r.cuisine) = lower($3))
       and ($4::text is null
            or strpos(lower(r.name), lower($4)) > 0
            or strpos(lower(r.cuisine), lower($4)) > 0)
     order by r.id`,
    [authenticatedUserId(req), filters.is_open, filters.cuisine ?? null, filters.query ?? null],
  );

  res.json({ restaurants: rows });
});

router.get('/:id/menu', requireAuth, async (req, res) => {
  const params = z.object({ id: z.string().trim().min(1).max(100) }).strict().safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: 'Invalid restaurant id', details: params.error.flatten() });
    return;
  }

  const filters = parseQuery(menuQuerySchema, req, res);
  if (!filters) return;

  const { rows } = await pool.query<MenuRow>(
    `select
       u.diet as user_diet,
       u.allergens as user_allergens,
       r.id as restaurant_id,
       r.name as restaurant_name,
       r.cuisine as restaurant_cuisine,
       r.is_open as restaurant_is_open,
       d.id as dish_id,
       d.name as dish_name,
       d.veg_type,
       d.jain_friendly,
       d.spice_level,
       d.allergens,
       d.price::text as price,
       d.prep_minutes,
       d.rating::text as rating
     from users u
     join restaurants r on lower(r.city) = lower(u.city)
     left join dishes d on d.restaurant_id = r.id
     where u.id = $1 and r.id = $2
     order by d.id`,
    [authenticatedUserId(req), params.data.id],
  );

  if (rows.length === 0) {
    res.status(404).json({ error: 'Restaurant not found' });
    return;
  }

  const first = rows[0];
  const menu = rows.filter((row) => row.dish_id !== null);
  const visibleDishes = menu
    .filter((row) => {
      if (
        row.veg_type === null ||
        row.jain_friendly === null ||
        row.spice_level === null ||
        row.allergens === null ||
        row.price === null
      ) {
        return false;
      }

      return (
        dishAllowedForDiet(first.user_diet, {
          veg_type: row.veg_type,
          jain_friendly: row.jain_friendly,
        }) &&
        !hasAllergenConflict(first.user_allergens, row.allergens) &&
        (filters.max_price === undefined || Number(row.price) <= filters.max_price) &&
        (filters.max_spice === undefined || row.spice_level <= filters.max_spice)
      );
    })
    .map((row) => ({
      id: row.dish_id,
      name: row.dish_name,
      veg_type: row.veg_type,
      jain_friendly: row.jain_friendly,
      spice_level: row.spice_level,
      allergens: normalizeAllergens(row.allergens ?? []),
      price: Number(row.price),
      prep_minutes: row.prep_minutes,
      rating: row.rating === null ? null : Number(row.rating),
    }));

  res.json({
    restaurant: {
      id: first.restaurant_id,
      name: first.restaurant_name,
      cuisine: first.restaurant_cuisine,
      is_open: first.restaurant_is_open,
    },
    dishes: visibleDishes,
    hidden_count: menu.length - visibleDishes.length,
  });
});

export default router;
