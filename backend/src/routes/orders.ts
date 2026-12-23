import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { authenticatedUserId, requireAuth } from '../auth/requireAuth.js';
import {
  cancelOrderForUser,
  createOrderPreviewForUser,
  getOrderForUser,
  getPendingOrderPreviewForUser,
  listOrdersForUser,
  OrderRuleError,
  placeOrderForUser,
} from '../services/orders.js';

const emptyObjectSchema = z.object({}).strict();
const previewBodySchema = z.object({
  max_total: z.number().finite().positive().max(99_999_999.99)
    .refine((value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-8)
    .optional(),
}).strict();
const placeOrderBodySchema = z.object({ confirmation_id: z.string().uuid() }).strict();
const orderIdSchema = z.object({ id: z.string().uuid() }).strict();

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

function sendRuleError(res: Response, error: unknown): boolean {
  if (!(error instanceof OrderRuleError)) return false;
  res.status(error.status).json({ error: error.code, ...error.details });
  return true;
}

const router = Router();

router.post('/preview', requireAuth, async (req, res) => {
  if (!hasNoQuery(req, res)) return;
  const input = parseInput(previewBodySchema, req.body ?? {}, res, 'request body');
  if (!input) return;
  try {
    res.status(201).json(await createOrderPreviewForUser(
      authenticatedUserId(req),
      input.max_total,
    ));
  } catch (error) {
    if (!sendRuleError(res, error)) throw error;
  }
});

router.get('/preview/pending', requireAuth, async (req, res) => {
  if (!hasNoQuery(req, res)) return;
  res.json({ preview: await getPendingOrderPreviewForUser(authenticatedUserId(req)) });
});

router.post('/', requireAuth, async (req, res) => {
  if (!hasNoQuery(req, res)) return;
  const input = parseInput(placeOrderBodySchema, req.body, res, 'request body');
  if (!input) return;
  try {
    const result = await placeOrderForUser(authenticatedUserId(req), input.confirmation_id);
    if ('reconfirm' in result) {
      res.status(409).json({ error: 'RECONFIRM_REQUIRED', ...result.reconfirm });
      return;
    }
    res.status(201).json(result);
  } catch (error) {
    if (!sendRuleError(res, error)) throw error;
  }
});

router.get('/', requireAuth, async (req, res) => {
  if (!hasNoQuery(req, res)) return;
  res.json({ orders: await listOrdersForUser(authenticatedUserId(req)) });
});

router.get('/:id', requireAuth, async (req, res) => {
  if (!hasNoQuery(req, res)) return;
  const params = parseInput(orderIdSchema, req.params, res, 'order id');
  if (!params) return;
  const order = await getOrderForUser(authenticatedUserId(req), params.id);
  if (!order) {
    res.status(404).json({ error: 'Order not found' });
    return;
  }
  res.json({ order });
});

router.post('/:id/cancel', requireAuth, async (req, res) => {
  if (!hasNoQuery(req, res) || !hasNoBody(req, res)) return;
  const params = parseInput(orderIdSchema, req.params, res, 'order id');
  if (!params) return;
  try {
    res.json(await cancelOrderForUser(authenticatedUserId(req), params.id));
  } catch (error) {
    if (!sendRuleError(res, error)) throw error;
  }
});

export default router;
