import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { env } from '../config/env.js';

const userIdSchema = z.string().uuid();

export function createUserToken(userId: string): string {
  return jwt.sign({}, env.JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: '60d',
    subject: userId,
  });
}

export function getTokenUserId(token: string): string | null {
  try {
    const payload = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] });
    if (typeof payload === 'string') return null;

    const result = userIdSchema.safeParse(payload.sub);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
