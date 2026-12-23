import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { env } from '../src/config/env.js';

const mocks = vi.hoisted(() => {
  const clientQuery = vi.fn();
  const release = vi.fn();
  const client = { query: clientQuery, release };
  return {
    poolQuery: vi.fn(),
    clientQuery,
    connect: vi.fn(),
    client,
    release,
  };
});

vi.mock('../src/db/pool.js', () => ({
  pool: {
    query: mocks.poolQuery,
    connect: mocks.connect,
  },
}));

import app from '../src/app.js';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const CART_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PREVIEW_ID = '33333333-3333-4333-8333-333333333333';
const NEXT_PREVIEW_ID = '44444444-4444-4444-8444-444444444444';
const ORDER_ID = '55555555-5555-4555-8555-555555555555';

const CART = {
  id: CART_A,
  restaurant_id: 'R001',
  version: 3,
  extra_allergens: [],
};
const PROFILE = {
  address: '12 Sample Road',
  city: 'Pune',
  lat: 18.52,
  lng: 73.85,
  diet: 'veg',
  allergens: [],
  budget: '1000.00',
};
const ITEMS = [
  {
    dish_id: 'D001',
    restaurant_id: 'R001',
    restaurant_city: 'Pune',
    restaurant_is_open: true,
    restaurant_lat: 18.52,
    restaurant_lng: 73.85,
    name: 'Masala Dosa',
    veg_type: 'veg',
    jain_friendly: true,
    allergens: [],
    price: '100.00',
    quantity: 2,
    prep_minutes: 10,
  },
];
const SNAPSHOT = {
  restaurant_id: 'R001',
  address: PROFILE.address,
  total: 200,
  eta_minutes: 10,
  eta_is_approximate: false,
  items: [{ dish_id: 'D001', name: 'Masala Dosa', unit_price: 100, quantity: 2 }],
};
const PREVIEW = {
  confirmation_id: PREVIEW_ID,
  user_id: USER_A,
  cart_id: CART_A,
  cart_version: 3,
  snapshot: SNAPSHOT,
  total: '200.00',
  max_total: '1000.00',
  level: 1 as const,
  expired: false,
  consumed_at: null,
};

function tokenFor(userId: string): string {
  return jwt.sign({}, env.JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: '60d',
    subject: userId,
  });
}

function configureTransaction(options?: {
  cart?: typeof CART | null;
  profile?: typeof PROFILE;
  items?: typeof ITEMS;
  preview?: typeof PREVIEW | null;
  previewId?: string;
}) {
  const cart = options?.cart === undefined ? CART : options.cart;
  const profile = options?.profile ?? PROFILE;
  const items = options?.items ?? ITEMS;
  const preview = options?.preview === undefined ? PREVIEW : options.preview;

  mocks.connect.mockResolvedValue(mocks.client);
  mocks.clientQuery.mockImplementation(async (sql: string) => {
    const statement = sql.toLowerCase().replace(/\s+/g, ' ').trim();
    if (statement === 'begin' || statement === 'commit' || statement === 'rollback') {
      return { rows: [] };
    }
    if (statement.includes('from carts where user_id =')) {
      return { rows: cart ? [cart] : [] };
    }
    if (statement.includes('from order_previews p') && statement.includes('for update')) {
      return { rows: preview ? [preview] : [] };
    }
    if (statement.includes('from users where id =')) return { rows: [profile] };
    if (statement.includes('from cart_items ci')) return { rows: items };
    if (statement.includes('select avg(lat) as lat')) {
      return { rows: [{ lat: 18.52, lng: 73.85 }] };
    }
    if (statement.startsWith('insert into order_previews')) {
      return {
        rows: [
          {
            confirmation_id: options?.previewId ?? NEXT_PREVIEW_ID,
            expires_at: new Date(Date.now() + 5 * 60 * 1000),
          },
        ],
      };
    }
    if (statement.startsWith('update order_previews')) return { rows: [] };
    if (statement.startsWith('insert into orders')) return { rows: [{ id: ORDER_ID }] };
    if (statement.startsWith('insert into order_items')) return { rows: [] };
    if (statement.startsWith('delete from cart_items')) return { rows: [] };
    if (statement.startsWith('update carts')) return { rows: [] };
    throw new Error(`Unexpected SQL in test: ${statement}`);
  });
}

describe('checkout and order history', () => {
  beforeEach(() => {
    mocks.poolQuery.mockReset();
    mocks.clientQuery.mockReset();
    mocks.connect.mockReset();
    mocks.release.mockReset();
  });

  it('creates a server-priced confirmation preview from the authenticated cart', async () => {
    configureTransaction();

    const response = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`)
      .send({});

    expect(response.status).toBe(201);
    expect(response.body.total).toBe(200);
    expect(response.body.items).toEqual(SNAPSHOT.items);
    expect(response.body.confirmation_id).toBe(NEXT_PREVIEW_ID);
    expect(response.body.eta_minutes).toBe(10);
    const cartLock = mocks.clientQuery.mock.calls.find(([sql]) =>
      String(sql).includes('from carts where user_id ='),
    );
    expect(cartLock?.[1]).toEqual([USER_A]);
    const previewInsert = mocks.clientQuery.mock.calls.find(([sql]) =>
      String(sql).startsWith('insert into order_previews'),
    );
    expect(previewInsert?.[1][0]).toBe(USER_A);
    expect(previewInsert?.[1][4]).toBe(200);
  });

  it('places an order atomically, records server-priced items, and clears the cart', async () => {
    configureTransaction();

    const response = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`)
      .send({ confirmation_id: PREVIEW_ID });

    expect(response.status).toBe(201);
    expect(response.body).toEqual({
      order_id: ORDER_ID,
      status: 'PLACED',
      total: 200,
      eta_minutes: 10,
    });
    const orderInsert = mocks.clientQuery.mock.calls.find(([sql]) =>
      String(sql).startsWith('insert into orders'),
    );
    expect(orderInsert?.[1]).toEqual([
      USER_A,
      'R001',
      PREVIEW_ID,
      200,
      PROFILE.address,
      10,
    ]);
    const itemInsert = mocks.clientQuery.mock.calls.find(([sql]) =>
      String(sql).startsWith('insert into order_items'),
    );
    expect(itemInsert?.[1]).toEqual([ORDER_ID, 'D001', 'Masala Dosa', '100.00', 2]);
    expect(mocks.clientQuery).toHaveBeenCalledWith(
      'delete from cart_items where cart_id = $1',
      [CART_A],
    );
    expect(
      mocks.clientQuery.mock.calls.some(([sql]) =>
        String(sql).includes("extra_allergens = '{}',"),
      ),
    ).toBe(true);
    expect(mocks.clientQuery).toHaveBeenCalledWith('commit');
    expect(mocks.clientQuery).not.toHaveBeenCalledWith('rollback');
  });

  it('rejects an empty cart during checkout', async () => {
    configureTransaction({ cart: null });

    const response = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`)
      .send({});

    expect(response.status).toBe(409);
    expect(response.body.error).toBe('EMPTY_CART');
    expect(mocks.clientQuery).toHaveBeenCalledWith('rollback');
    expect(
      mocks.clientQuery.mock.calls.some(([sql]) =>
        String(sql).startsWith('insert into order_previews'),
      ),
    ).toBe(false);
  });

  it.each([
    [{ ...ITEMS[0], restaurant_is_open: false }, PROFILE, 'RESTAURANT_CLOSED'],
    [{ ...ITEMS[0], veg_type: 'nonveg' }, PROFILE, 'DIET_CONFLICT'],
    [{ ...ITEMS[0], allergens: ['dairy'] }, { ...PROFILE, allergens: ['milk'] }, 'ALLERGEN_CONFLICT'],
  ])('revalidates closed or incompatible items before creating an order', async (item, profile, code) => {
    configureTransaction({ items: [item], profile });

    const response = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`)
      .send({ confirmation_id: PREVIEW_ID });

    expect(response.status).toBe(409);
    expect(response.body.error).toBe(code);
    expect(
      mocks.clientQuery.mock.calls.some(([sql]) => String(sql).startsWith('insert into orders')),
    ).toBe(false);
    expect(mocks.clientQuery).toHaveBeenCalledWith('rollback');
  });

  it('rejects carts containing dishes from different restaurants', async () => {
    configureTransaction({
      items: [
        ITEMS[0],
        { ...ITEMS[0], dish_id: 'D002', restaurant_id: 'R002' },
      ],
    });

    const response = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`)
      .send({});

    expect(response.status).toBe(409);
    expect(response.body.error).toBe('DIFFERENT_RESTAURANT');
  });

  it('requires a second confirmation for orders above the threshold', async () => {
    const expensiveItems = [{ ...ITEMS[0], price: '2500.00', quantity: 1 }];
    const largePreview = {
      ...PREVIEW,
      snapshot: { ...SNAPSHOT, total: 2500 },
      total: '2500.00',
      max_total: '3000.00',
    };
    configureTransaction({
      items: expensiveItems,
      profile: { ...PROFILE, budget: '3000.00' },
      preview: largePreview,
      previewId: NEXT_PREVIEW_ID,
    });

    const response = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`)
      .send({ confirmation_id: PREVIEW_ID });

    expect(response.status).toBe(409);
    expect(response.body.error).toBe('RECONFIRM_REQUIRED');
    expect(response.body.confirmation_id).toBe(NEXT_PREVIEW_ID);
    expect(
      mocks.clientQuery.mock.calls.some(([sql]) => String(sql).startsWith('insert into orders')),
    ).toBe(false);
  });

  it('lists only orders owned by the authenticated user', async () => {
    mocks.poolQuery.mockResolvedValueOnce({
      rows: [
        {
          id: ORDER_ID,
          restaurant_id: 'R001',
          total: '200.00',
          address: PROFILE.address,
          eta_minutes: 10,
          placed_at: new Date(),
          cancelled_at: null,
          items: SNAPSHOT.items,
        },
      ],
    });

    const response = await request(app)
      .get('/api/orders')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`);

    expect(response.status).toBe(200);
    expect(response.body.orders).toHaveLength(1);
    expect(response.body.orders[0].id).toBe(ORDER_ID);
    expect(mocks.poolQuery.mock.calls[0][1]).toEqual([USER_A]);
    expect(mocks.poolQuery.mock.calls[0][1]).not.toContain(USER_B);
  });

  it('does not expose another user order by id', async () => {
    mocks.poolQuery.mockResolvedValueOnce({ rows: [] });
    const otherOrderId = '66666666-6666-4666-8666-666666666666';

    const response = await request(app)
      .get(`/api/orders/${otherOrderId}`)
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`);

    expect(response.status).toBe(404);
    expect(mocks.poolQuery.mock.calls[0][1]).toEqual([USER_A, otherOrderId]);
    expect(mocks.poolQuery.mock.calls[0][1]).not.toContain(USER_B);
  });

  it('returns a pending preview only for the authenticated user', async () => {
    mocks.poolQuery.mockResolvedValueOnce({
      rows: [
        {
          confirmation_id: PREVIEW_ID,
          expires_at: new Date(Date.now() + 60_000),
          snapshot: SNAPSHOT,
          total: '200.00',
          max_total: '1000.00',
          level: 1,
        },
      ],
    });

    const response = await request(app)
      .get('/api/orders/preview/pending')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`);

    expect(response.status).toBe(200);
    expect(response.body.preview.confirmation_id).toBe(PREVIEW_ID);
    expect(mocks.poolQuery.mock.calls[0][1]).toEqual([USER_A]);
  });

  it('rejects unrecognized order request fields', async () => {
    const response = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`)
      .send({ user_id: USER_B });

    expect(response.status).toBe(400);
    expect(mocks.connect).not.toHaveBeenCalled();
  });

  it('cancels a PLACED order through the REST endpoint', async () => {
    mocks.connect.mockResolvedValue(mocks.client);
    mocks.clientQuery.mockImplementation(async (sql: string, values?: unknown[]) => {
      const statement = sql.toLowerCase().replace(/\s+/g, ' ').trim();
      if (['begin', 'commit', 'rollback'].includes(statement)) return { rows: [] };
      if (statement.includes('from orders where id = $1 and user_id = $2')) {
        expect(values).toEqual([ORDER_ID, USER_A]);
        return {
          rows: [{
            id: ORDER_ID,
            placed_at: new Date(),
            cancelled_at: null,
            eta_minutes: 60,
          }],
        };
      }
      if (statement.startsWith('update orders set cancelled_at')) {
        return { rows: [{ id: ORDER_ID }] };
      }
      throw new Error(`Unexpected SQL in cancel test: ${statement}`);
    });

    const response = await request(app)
      .post(`/api/orders/${ORDER_ID}/cancel`)
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`)
      .send({});

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ order_id: ORDER_ID, status: 'CANCELLED' });
  });
});
