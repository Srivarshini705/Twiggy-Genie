import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { authenticatedUserId, requireAuth } from '../auth/requireAuth.js';
import {
  addCartItemForUser,
  CartRuleError,
  clearCartForUser,
  getCartForUser,
  removeCartItemForUser,
  setCartItemQuantityForUser,
  type CartView,
} from '../services/cart.js';

const emptyObjectSchema = z.object({}).strict();
const addItemSchema = z.object({
  dish_id: z.string().trim().min(1).max(100),
  quantity: z.number().int().min(0).max(20),
  mode: z.enum(['add', 'set']).default('add'),
  replace_cart: z.boolean().default(false),
}).strict().refine((input) => input.mode === 'set' || input.quantity >= 1, {
  message: 'Quantity must be at least 1 when adding',
  path: ['quantity'],
});
const updateItemSchema = z.object({ quantity: z.number().int().min(0).max(20) }).strict();
const itemIdSchema = z.object({ id: z.string().trim().min(1).max(100) }).strict();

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

async function respondWithCart(res: Response, operation: () => Promise<CartView>): Promise<void> {
  try {
    res.json({ cart: await operation() });
  } catch (error) {
    if (!(error instanceof CartRuleError)) throw error;
    res.status(error.status).json({ error: error.code });
  }
}

const router = Router();

router.get('/', requireAuth, async (req, res) => {
  if (!hasNoQuery(req, res)) return;
  res.json({ cart: await getCartForUser(authenticatedUserId(req)) });
});

router.post('/items', requireAuth, async (req, res) => {
  if (!hasNoQuery(req, res)) return;
  const input = parseInput(addItemSchema, req.body, res, 'request body');
  if (!input) return;
  await respondWithCart(res, () => addCartItemForUser(authenticatedUserId(req), input));
});

router.patch('/items/:id', requireAuth, async (req, res) => {
  if (!hasNoQuery(req, res)) return;
  const params = parseInput(itemIdSchema, req.params, res, 'item id');
  if (!params) return;
  const input = parseInput(updateItemSchema, req.body, res, 'request body');
  if (!input) return;
  await respondWithCart(res, () =>
    setCartItemQuantityForUser(authenticatedUserId(req), params.id, input.quantity));
});

router.delete('/items/:id', requireAuth, async (req, res) => {
  if (!hasNoQuery(req, res)) return;
  const params = parseInput(itemIdSchema, req.params, res, 'item id');
  if (!params) return;
  if (!hasNoBody(req, res)) return;
  await respondWithCart(res, () =>
    removeCartItemForUser(authenticatedUserId(req), params.id));
});

router.delete('/', requireAuth, async (req, res) => {
  if (!hasNoQuery(req, res) || !hasNoBody(req, res)) return;
  await respondWithCart(res, () => clearCartForUser(authenticatedUserId(req)));
});

export default router;
