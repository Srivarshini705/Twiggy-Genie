import app from './app.js';
import { pool } from './db/pool.js';
import { env } from './config/env.js';

const server = app.listen(env.PORT, () => {
  console.log(`Backend listening on port ${env.PORT}`);
});

function shutdown() {
  server.close(() => {
    void pool.end();
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
