import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

const { query } = vi.hoisted(() => ({
  query: vi.fn(),
}));

vi.mock('../src/db/pool.js', () => ({
  pool: { query },
}));

import app from '../src/app.js';

describe('GET /health', () => {
  afterEach(() => {
    query.mockReset();
  });

  it('returns 200 when the database query succeeds', async () => {
    query.mockResolvedValueOnce({ rows: [{ '?column?': 1 }] });

    const response = await request(app).get('/health');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ok: true });
    expect(query).toHaveBeenCalledWith('select 1');
  });

  it('returns an error status when the database query fails', async () => {
    const error = new Error('database unavailable');
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    query.mockRejectedValueOnce(error);

    const response = await request(app).get('/health');

    expect(response.status).toBe(503);
    expect(response.body).toEqual({ ok: false, error: 'Database health check failed' });
    expect(errorLog).toHaveBeenCalledWith('[health] database check failed', error);
    errorLog.mockRestore();
  });

  it('returns a clean JSON 404 for unknown routes', async () => {
    const response = await request(app).get('/missing');

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: 'Not found' });
  });

  it('rejects request bodies larger than the configured limit', async () => {
    const response = await request(app)
      .post('/health')
      .send({ payload: 'x'.repeat(1_048_576) });

    expect(response.status).toBe(413);
    expect(response.body).toEqual({ error: 'Request body is too large' });
  });
});
