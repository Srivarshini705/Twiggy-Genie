import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { env } from '../src/config/env.js';
import { hashPassword, verifyPassword } from '../src/auth/password.js';

const { query } = vi.hoisted(() => ({
  query: vi.fn(),
}));

vi.mock('../src/db/pool.js', () => ({
  pool: { query },
}));

import app from '../src/app.js';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const PROFILE_A = {
  id: USER_A,
  email: 'a@example.com',
  address: '',
  city: 'Pune',
  lat: null,
  lng: null,
  diet: 'veg' as const,
  allergens: ['dairy'],
  budget: '500.00',
};

function tokenFor(userId: string): string {
  return jwt.sign({}, env.JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: '60d',
    subject: userId,
  });
}

describe('authentication and profile routes', () => {
  beforeEach(() => {
    query.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ['GET', '/api/profile'],
    ['PATCH', '/api/profile'],
  ] as const)('%s rejects a missing token with 401', async (method, path) => {
    const response =
      method === 'GET'
        ? await request(app).get(path)
        : await request(app).patch(path).send({ city: 'Pune' });

    expect(response.status).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    ['GET', '/api/profile'],
    ['PATCH', '/api/profile'],
  ] as const)('%s rejects an invalid token with 401', async (method, path) => {
    const response =
      method === 'GET'
        ? await request(app).get(path).set('Authorization', 'Bearer invalid-token')
        : await request(app)
            .patch(path)
            .set('Authorization', 'Bearer invalid-token')
            .send({ city: 'Pune' });

    expect(response.status).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });

  it('only reads the profile belonging to the token subject', async () => {
    query.mockResolvedValueOnce({ rows: [PROFILE_A] });

    const response = await request(app)
      .get(`/api/profile?user_id=${USER_B}`)
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`);

    expect(response.status).toBe(200);
    expect(response.body.id).toBe(USER_A);
    expect(query.mock.calls[0][1]).toEqual([USER_A]);
    expect(query.mock.calls[0][1]).not.toContain(USER_B);
  });

  it('rejects attempts to provide another user id in a profile update', async () => {
    const response = await request(app)
      .patch('/api/profile')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`)
      .send({ user_id: USER_B, city: 'Mumbai' });

    expect(response.status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });

  it('updates only the profile belonging to the token subject', async () => {
    query.mockResolvedValueOnce({
      rows: [{ ...PROFILE_A, city: 'Mumbai' }],
    });

    const response = await request(app)
      .patch('/api/profile')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`)
      .send({ city: 'Mumbai' });

    expect(response.status).toBe(200);
    expect(response.body.city).toBe('Mumbai');
    expect(query.mock.calls[0][0]).toContain('where id = $2');
    expect(query.mock.calls[0][1]).toEqual(['Mumbai', USER_A]);
    expect(query.mock.calls[0][1]).not.toContain(USER_B);
  });

  it('creates an eval user with normalized allergens and returns its token', async () => {
    query.mockResolvedValueOnce({ rows: [{ id: USER_A }] });

    const response = await request(app).post('/api/eval/token').send({
      diet: 'jain',
      allergens: ['peanuts', 'milk', 'nuts', ' PEANUT '],
      city: 'Pune',
      budget: 500,
    });

    expect(response.status).toBe(200);
    expect(response.body).toHaveProperty('token');
    expect(query.mock.calls[0][1][4]).toEqual(['dairy', 'peanut', 'tree_nut']);
    expect(query.mock.calls[0][1][0]).toMatch(/^eval-.*@twiggy-genie\.invalid$/);
    const payload = jwt.verify(response.body.token, env.JWT_SECRET, {
      algorithms: ['HS256'],
    });
    expect(typeof payload === 'string' ? null : payload.sub).toBe(USER_A);
  });

  it('creates an account with a bcrypt password hash and returns a user token', async () => {
    query.mockResolvedValueOnce({ rows: [{ id: USER_A }] });

    const response = await request(app)
      .post('/api/auth/signup')
      .send({
        email: 'New.User@example.com',
        password: 'correct horse battery',
        profile: { city: 'Pune', diet: 'veg', allergens: ['milk'], budget: 500 },
      });

    expect(response.status).toBe(201);
    const values = query.mock.calls[0][1];
    expect(values[0]).toBe('new.user@example.com');
    expect(await verifyPassword('correct horse battery', values[1])).toBe(true);
    expect(values[7]).toEqual(['dairy']);
    const payload = jwt.verify(response.body.token, env.JWT_SECRET, {
      algorithms: ['HS256'],
    });
    expect(typeof payload === 'string' ? null : payload.sub).toBe(USER_A);
  });

  it('logs in with a valid password', async () => {
    query.mockResolvedValueOnce({
      rows: [{ id: USER_A, password_hash: await hashPassword('correct horse battery') }],
    });

    const response = await request(app)
      .post('/api/auth/login')
      .send({ email: 'A@example.com', password: 'correct horse battery' });

    expect(response.status).toBe(200);
    const payload = jwt.verify(response.body.token, env.JWT_SECRET, {
      algorithms: ['HS256'],
    });
    expect(typeof payload === 'string' ? null : payload.sub).toBe(USER_A);
    expect(query.mock.calls[0][1]).toEqual(['a@example.com']);
  });

  it('rejects unknown keys in request bodies', async () => {
    const response = await request(app).post('/api/eval/token').send({
      diet: 'veg',
      allergens: [],
      city: 'Pune',
      budget: 500,
      user_id: USER_B,
    });

    expect(response.status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });
});
