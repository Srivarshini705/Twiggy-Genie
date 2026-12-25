import express from 'express';
import helmet from 'helmet';
import { pool } from './db/pool.js';
import authRouter, { evalRouter } from './routes/auth.js';
import cartRouter from './routes/cart.js';
import orderRouter from './routes/orders.js';
import profileRouter from './routes/profile.js';
import restaurantRouter from './routes/restaurants.js';
import mcpRouter from './routes/mcp.js';

const app = express();
app.set('trust proxy', 1);
app.use(helmet());
app.use(express.json({ limit: '1mb' }));

app.get('/health', async (_req, res) => {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      pool.query('select 1'),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error('Health check timed out')), 5_000);
      }),
    ]);
    res.json({ ok: true });
  } catch (error) {
    console.error('[health] database check failed', error);
    res.status(503).json({ ok: false, error: 'Database health check failed' });
  } finally {
    if (timeout) clearTimeout(timeout);
  }
});

app.use('/api/auth', authRouter);
app.use('/api/eval', evalRouter);
app.use('/api/profile', profileRouter);
app.use('/api/restaurants', restaurantRouter);
app.use('/api/cart', cartRouter);
app.use('/api/orders', orderRouter);
app.use(mcpRouter);

app.use((_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  const status =
    typeof error === 'object' && error !== null && 'status' in error &&
    typeof error.status === 'number' && error.status >= 400 && error.status <= 599
      ? error.status
      : 500;
  const message =
    status === 413
      ? 'Request body is too large'
      : status === 400
        ? 'Invalid request body'
        : status === 404
          ? 'Not found'
          : 'Internal server error';

  if (status >= 500) console.error('[api] request failed', error);
  res.status(status).json({ error: message });
});

export default app;
