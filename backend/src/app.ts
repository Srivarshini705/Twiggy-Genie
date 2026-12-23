import express from 'express';
import { pool } from './db/pool.js';
import authRouter, { evalRouter } from './routes/auth.js';
import cartRouter from './routes/cart.js';
import chatRouter from './routes/chat.js';
import orderRouter from './routes/orders.js';
import profileRouter from './routes/profile.js';
import restaurantRouter from './routes/restaurants.js';
import mcpRouter from './routes/mcp.js';

const app = express();

app.use(express.json());

app.get('/health', async (_req, res) => {
  await pool.query('select 1');
  res.json({ ok: true });
});

app.use('/api/auth', authRouter);
app.use('/api/eval', evalRouter);
app.use('/api/profile', profileRouter);
app.use('/api/restaurants', restaurantRouter);
app.use('/api/cart', cartRouter);
app.use('/api/chat', chatRouter);
app.use('/api/orders', orderRouter);
app.use(mcpRouter);

export default app;
