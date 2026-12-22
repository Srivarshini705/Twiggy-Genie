import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  JWT_SECRET: z
    .string()
    .regex(/^[a-f\d]{64}$/i, 'JWT_SECRET must be 32 random bytes encoded as hex'),
  PORT: z.coerce.number().int().positive().default(3000),
  SIM_SPEED: z.coerce.number().finite().positive().default(30),
});

export const env = envSchema.parse(process.env);
