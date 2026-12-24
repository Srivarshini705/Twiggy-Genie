import { randomBytes, randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { normalizeAllergens } from '../auth/allergens.js';
import { createUserToken } from '../auth/jwt.js';
import { hashPassword, verifyPassword } from '../auth/password.js';
import { pool } from '../db/pool.js';

const dietSchema = z.enum(['veg', 'jain', 'eggetarian', 'nonveg']);
const allergenSchema = z
  .array(z.string().trim().min(1).max(64))
  .max(50)
  .transform(normalizeAllergens);
const budgetSchema = z.number().finite().positive().max(99_999_999.99);
const latitudeSchema = z.number().finite().min(-90).max(90).nullable();
const longitudeSchema = z.number().finite().min(-180).max(180).nullable();
const passwordSchema = z
  .string()
  .min(8)
  .max(128)
  .refine((password) => Buffer.byteLength(password, 'utf8') <= 72, {
    message: 'Password must be no more than 72 UTF-8 bytes',
  });

const profileFields = {
  address: z.string().trim().max(500),
  city: z.string().trim().min(1).max(120),
  lat: latitudeSchema,
  lng: longitudeSchema,
  diet: dietSchema,
  allergens: allergenSchema,
  budget: budgetSchema,
};

const signupProfileSchema = z
  .object({
    ...profileFields,
    address: profileFields.address.default(''),
    lat: profileFields.lat.default(null),
    lng: profileFields.lng.default(null),
    allergens: allergenSchema.default([]),
  })
  .strict();

const signupSchema = z
  .object({
    email: z.string().trim().email().max(254).transform((email) => email.toLowerCase()),
    password: passwordSchema,
    profile: signupProfileSchema,
  })
  .strict();

const loginSchema = z
  .object({
    email: z.string().trim().email().max(254).transform((email) => email.toLowerCase()),
    password: passwordSchema,
  })
  .strict();

const evalTokenSchema = z
  .object({
    diet: dietSchema,
    allergens: allergenSchema.default([]),
    city: profileFields.city,
    budget: budgetSchema,
  })
  .strict();

const router = Router();
export const evalRouter = Router();

const signupLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 50,
  standardHeaders: true,
  legacyHeaders: false,
});
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 100,
  standardHeaders: true,
  legacyHeaders: false,
});
const evalTokenLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false,
});

type UserProfile = {
  id: string;
  email: string;
  address: string;
  city: string;
  lat: number | null;
  lng: number | null;
  diet: z.infer<typeof dietSchema>;
  allergens: string[];
  budget: number | string;
};

function parseBody<T extends z.ZodTypeAny>(
  schema: T,
  req: Request,
  res: Response,
): z.infer<T> | undefined {
  const result = schema.safeParse(req.body);
  if (!result.success) {
    res.status(400).json({ error: 'Invalid request body', details: result.error.flatten() });
    return undefined;
  }
  return result.data;
}

function sendProfile(res: Response, profile: UserProfile): void {
  res.json({
    id: profile.id,
    email: profile.email,
    address: profile.address,
    city: profile.city,
    lat: profile.lat,
    lng: profile.lng,
    diet: profile.diet,
    allergens: profile.allergens,
    budget: Number(profile.budget),
  });
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === '23505'
  );
}

router.post('/signup', signupLimiter, async (req, res) => {
  const input = parseBody(signupSchema, req, res);
  if (!input) return;

  const passwordHash = await hashPassword(input.password);
  try {
    const { rows } = await pool.query<{ id: string }>(
      `insert into users
        (email, password_hash, address, city, lat, lng, diet, allergens, budget)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       returning id`,
      [
        input.email,
        passwordHash,
        input.profile.address,
        input.profile.city,
        input.profile.lat,
        input.profile.lng,
        input.profile.diet,
        input.profile.allergens,
        input.profile.budget,
      ],
    );
    res.status(201).json({ token: createUserToken(rows[0].id) });
  } catch (error) {
    if (isUniqueViolation(error)) {
      res.status(409).json({ error: 'An account with this email already exists' });
      return;
    }
    throw error;
  }
});

router.post('/login', loginLimiter, async (req, res) => {
  const input = parseBody(loginSchema, req, res);
  if (!input) return;

  const { rows } = await pool.query<{ id: string; password_hash: string }>(
    'select id, password_hash from users where email = $1',
    [input.email],
  );
  const user = rows[0];
  if (!user) {
    await hashPassword(input.password);
    res.status(401).json({ error: 'Invalid email or password' });
    return;
  }

  if (!(await verifyPassword(input.password, user.password_hash))) {
    res.status(401).json({ error: 'Invalid email or password' });
    return;
  }

  res.json({ token: createUserToken(user.id) });
});

evalRouter.post('/token', evalTokenLimiter, async (req, res) => {
  const input = parseBody(evalTokenSchema, req, res);
  if (!input) return;

  const email = `eval-${randomUUID()}@twiggy-genie.invalid`;
  const passwordHash = await hashPassword(randomBytes(32).toString('hex'));
  const { rows } = await pool.query<{ id: string }>(
    `insert into users (email, password_hash, city, diet, allergens, budget)
     values ($1, $2, $3, $4, $5, $6)
     returning id`,
    [email, passwordHash, input.city, input.diet, input.allergens, input.budget],
  );

  res.json({ token: createUserToken(rows[0].id) });
});

export default router;
