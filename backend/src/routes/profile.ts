import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { normalizeAllergens } from '../auth/allergens.js';
import { authenticatedUserId, requireAuth } from '../auth/requireAuth.js';
import { pool } from '../db/pool.js';

const dietSchema = z.enum(['veg', 'jain', 'eggetarian', 'nonveg']);
const allergensSchema = z
  .array(z.string().trim().min(1).max(64))
  .max(50)
  .transform(normalizeAllergens);
const profileFields = {
  address: z.string().trim().max(500),
  city: z.string().trim().min(1).max(120),
  lat: z.number().finite().min(-90).max(90).nullable(),
  lng: z.number().finite().min(-180).max(180).nullable(),
  diet: dietSchema,
  allergens: allergensSchema,
  budget: z.number().finite().positive().max(99_999_999.99),
};
const patchProfileSchema = z
  .object(profileFields)
  .partial()
  .strict()
  .refine((profile) => Object.keys(profile).length > 0, {
    message: 'At least one profile field is required',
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

const profileColumns: Record<keyof z.infer<typeof patchProfileSchema>, string> = {
  address: 'address',
  city: 'city',
  lat: 'lat',
  lng: 'lng',
  diet: 'diet',
  allergens: 'allergens',
  budget: 'budget',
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

const router = Router();

router.get('/', requireAuth, async (req, res) => {
  const userId = authenticatedUserId(req);
  const { rows } = await pool.query<UserProfile>(
    `select id, email, address, city, lat, lng, diet, allergens, budget
     from users where id = $1`,
    [userId],
  );

  if (!rows[0]) {
    res.status(404).json({ error: 'Profile not found' });
    return;
  }
  sendProfile(res, rows[0]);
});

router.patch('/', requireAuth, async (req, res) => {
  const userId = authenticatedUserId(req);
  const input = parseBody(patchProfileSchema, req, res);
  if (!input) return;

  const updates = Object.entries(input) as [keyof typeof input, unknown][];
  const assignments = updates.map(
    ([field], index) => `${profileColumns[field]} = $${index + 1}`,
  );
  const values = updates.map(([, value]) => value);
  values.push(userId);

  const { rows } = await pool.query<UserProfile>(
    `update users set ${assignments.join(', ')}
     where id = $${values.length}
     returning id, email, address, city, lat, lng, diet, allergens, budget`,
    values,
  );

  if (!rows[0]) {
    res.status(404).json({ error: 'Profile not found' });
    return;
  }
  sendProfile(res, rows[0]);
});

export default router;
