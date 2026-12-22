import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { parse } from 'dotenv';
import { expect, it } from 'vitest';

const localEnv = parse(readFileSync(resolve(process.cwd(), '.env')));
const databaseUrl = localEnv.DATABASE_URL?.trim() ?? '';

it('connects to the configured database and runs select 1', async () => {
  expect(databaseUrl, 'Set DATABASE_URL in backend/.env before running this test').toBeTruthy();

  let pool: Pool | undefined;

  try {
    pool = new Pool({ connectionString: databaseUrl });
    const result = await pool.query('select 1');
    expect(result.rows).toEqual([{ '?column?': 1 }]);
  } catch {
    throw new Error('Database connection failed; check DATABASE_URL in backend/.env.');
  } finally {
    await pool?.end();
  }
});
