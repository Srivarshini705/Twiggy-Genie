import express from 'express';
import { pool } from './db/pool.js';

const app = express();

app.get('/health', async (_req, res) => {
  await pool.query('select 1');
  res.json({ ok: true });
});

export default app;
