import type { Request, RequestHandler } from 'express';
import { getTokenUserId } from './jwt.js';

declare global {
  // Express request augmentation is declaration merging, required for verified auth state.
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      userId?: string;
    }
  }
}

export const requireAuth: RequestHandler = (req, res, next) => {
  const authorization = req.get('authorization');
  const match = authorization?.match(/^Bearer ([^\s]+)$/i);
  const userId = match ? getTokenUserId(match[1]) : null;

  if (!userId) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  req.userId = userId;
  next();
};

export function authenticatedUserId(req: Request): string {
  if (!req.userId) {
    throw new Error('Authenticated route missing verified user id');
  }
  return req.userId;
}
