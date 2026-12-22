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
    query.mockRejectedValueOnce(new Error('database unavailable'));

    const response = await request(app).get('/health');

    expect(response.status).toBeGreaterThanOrEqual(500);
  });
});
