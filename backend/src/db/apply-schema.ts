import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { pool } from './pool.js';

try {
  const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  await pool.query(schema);
  console.log('Database schema applied.');
} catch {
  console.error('Schema setup failed; check backend/.env and database access.');
  process.exitCode = 1;
} finally {
  await pool.end();
}
