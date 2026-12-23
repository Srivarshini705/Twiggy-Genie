import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { authenticatedUserId, requireAuth } from '../auth/requireAuth.js';
import { getMenuForUser, searchRestaurantsForUser } from '../services/restaurants.js';

const numericQuery = z
  .string()
  .regex(/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/)
  .transform(Number)
  .pipe(z.number().finite().nonnegative());
const integerQuery = z
  .string()
  .regex(/^\d+$/)
  .transform(Number)
  .pipe(z.number().int().nonnegative());
const searchQuerySchema = z.object({
  cuisine: z.string().trim().min(1).max(80).optional(),
  is_open: z.enum(['true', 'false']).optional(),
  query: z.string().trim().min(1).max(100).optional(),
  max_price: numericQuery.optional(),
  min_rating: numericQuery.pipe(z.number().max(5)).optional(),
  veg: z.enum(['true', 'false']).optional(),
  max_eta: integerQuery.pipe(z.number().positive()).optional(),
}).strict();
const menuQuerySchema = z.object({
  max_price: numericQuery.optional(),
  max_spice: integerQuery.pipe(z.number().max(5)).optional(),
}).strict();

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
  const input = parseQuery(searchQuerySchema, req, res);
  if (!input) return;
  const restaurants = await searchRestaurantsForUser(authenticatedUserId(req), {
    cuisine: input.cuisine,
    isOpen: input.is_open === undefined ? true : input.is_open === 'true',
    query: input.query,
    maxPrice: input.max_price,
    minRating: input.min_rating,
    vegOnly: input.veg === 'true',
    maxEtaMinutes: input.max_eta,
  });
  res.json({ restaurants });
});

router.get('/:id/menu', requireAuth, async (req, res) => {
  const params = z.object({ id: z.string().trim().min(1).max(100) }).strict().safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: 'Invalid restaurant id', details: params.error.flatten() });
    return;
  }
  const filters = parseQuery(menuQuerySchema, req, res);
  if (!filters) return;
  const menu = await getMenuForUser(authenticatedUserId(req), params.data.id, {
    maxPrice: filters.max_price,
    maxSpice: filters.max_spice,
  });
  if (!menu) {
    res.status(404).json({ error: 'Restaurant not found' });
    return;
  }
  res.json(menu);
});

export default router;
