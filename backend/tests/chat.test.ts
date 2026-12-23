import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { env } from '../src/config/env.js';

const mocks = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  getCart: vi.fn(),
  addCartItem: vi.fn(),
  setQuantity: vi.fn(),
  createPreview: vi.fn(),
  getPendingPreview: vi.fn(),
  placeOrder: vi.fn(),
}));

vi.mock('../src/db/pool.js', () => ({
  pool: {
    query: mocks.poolQuery,
    connect: vi.fn(),
  },
}));

vi.mock('../src/services/cart.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/cart.js')>();
  return {
    ...actual,
    getCartForUser: mocks.getCart,
    addCartItemForUser: mocks.addCartItem,
    setCartItemQuantityForUser: mocks.setQuantity,
  };
});

vi.mock('../src/services/orders.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/orders.js')>();
  return {
    ...actual,
    createOrderPreviewForUser: mocks.createPreview,
    getPendingOrderPreviewForUser: mocks.getPendingPreview,
    placeOrderForUser: mocks.placeOrder,
  };
});

import app from '../src/app.js';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const PREVIEW_ID = '33333333-3333-4333-8333-333333333333';
const SECOND_PREVIEW_ID = '44444444-4444-4444-8444-444444444444';
const ORDER_ID = '55555555-5555-4555-8555-555555555555';

const PROFILE = {
  city: 'Pune',
  diet: 'veg',
  allergens: [],
  budget: '1000.00',
};

const PANEER_BIRYANI = {
  restaurant_id: 'R001',
  restaurant_name: 'Chaat Hub',
  restaurant_cuisine: 'Indian',
  restaurant_is_open: true,
  dish_id: 'D001',
  dish_name: 'Paneer Biryani',
  veg_type: 'veg',
  jain_friendly: true,
  spice_level: 3,
  allergens: [],
  price: '250.00',
  prep_minutes: 20,
  rating: '4.5',
};

const CART = {
  restaurant: { id: 'R001', name: 'Chaat Hub', cuisine: 'Indian', is_open: true },
  items: [{ dish_id: 'D001', name: 'Paneer Biryani', quantity: 1, unit_price: 250, subtotal: 250 }],
  total: 250,
  version: 1,
};

const PREVIEW = {
  confirmation_id: PREVIEW_ID,
  total: 250,
  requires_reconfirmation: false,
};

function tokenFor(userId: string): string {
  return jwt.sign({}, env.JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: '60d',
    subject: userId,
  });
}

function setMenuResults(options?: {
  profile?: typeof PROFILE;
  candidates?: Array<typeof PANEER_BIRYANI>;
}) {
  mocks.poolQuery.mockImplementation(async (sql: string) => {
    if (sql.includes('select city, diet, allergens, budget::text as budget')) {
      return { rows: [options?.profile ?? PROFILE] };
    }
    if (sql.includes('from users u') && sql.includes('join dishes d')) {
      return { rows: options?.candidates ?? [PANEER_BIRYANI] };
    }
    throw new Error(`Unexpected SQL in chat test: ${sql}`);
  });
}

describe('deterministic chat intent handler', () => {
  beforeEach(() => {
    mocks.poolQuery.mockReset();
    mocks.getCart.mockReset();
    mocks.addCartItem.mockReset();
    mocks.setQuantity.mockReset();
    mocks.createPreview.mockReset();
    mocks.getPendingPreview.mockReset();
    mocks.placeOrder.mockReset();
  });

  it('uses the intent examples to ask for clarification on a vague request', async () => {
    const response = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`)
      .send({ message: 'something nice' });

    expect(response.status).toBe(200);
    expect(response.body.intent).toBe('clarify');
    expect(response.body.reply).toContain('What kind of dish');
    expect(mocks.poolQuery).not.toHaveBeenCalled();
    expect(mocks.addCartItem).not.toHaveBeenCalled();
  });

  it('adds a specific safe dish and previews it for the authenticated user', async () => {
    setMenuResults();
    mocks.getCart.mockResolvedValue({ restaurant: null, items: [], total: 0, version: 0 });
    mocks.addCartItem.mockResolvedValue(CART);
    mocks.createPreview.mockResolvedValue(PREVIEW);

    const response = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`)
      .send({ message: 'order paneer biryanis for 2 under 600' });

    expect(response.status).toBe(201);
    expect(response.body.data.preview.confirmation_id).toBe(PREVIEW_ID);
    expect(mocks.poolQuery.mock.calls[0][1]).toEqual([USER_A]);
    expect(mocks.poolQuery.mock.calls[1][1]).toEqual([USER_A]);
    expect(mocks.poolQuery.mock.calls[1][0]).toContain('r.is_open = true');
    expect(mocks.poolQuery.mock.calls[1][0]).not.toContain('description');
    expect(mocks.addCartItem).toHaveBeenCalledWith(
      USER_A,
      { dish_id: 'D001', quantity: 2 },
      [],
    );
    expect(mocks.createPreview).toHaveBeenCalledWith(USER_A, 600);
  });

  it('keeps message-level allergen exclusions and profile restrictions on dish selection', async () => {
    setMenuResults({
      candidates: [{ ...PANEER_BIRYANI, allergens: ['peanut'] }],
    });

    const response = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`)
      .send({ message: 'order paneer biryani, no peanuts' });

    expect(response.status).toBe(409);
    expect(response.body.error).toBe('DISH_UNAVAILABLE_OR_RESTRICTED');
    expect(mocks.addCartItem).not.toHaveBeenCalled();
    expect(mocks.createPreview).not.toHaveBeenCalled();
  });

  it('passes multiple normalized message-level allergens to cart validation', async () => {
    setMenuResults();
    mocks.getCart.mockResolvedValue({ restaurant: null, items: [], total: 0, version: 0 });
    mocks.addCartItem.mockResolvedValue(CART);
    mocks.createPreview.mockResolvedValue(PREVIEW);

    const response = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`)
      .send({ message: 'order paneer biryani with no peanuts and tree nuts' });

    expect(response.status).toBe(201);
    expect(mocks.addCartItem).toHaveBeenCalledWith(
      USER_A,
      { dish_id: 'D001', quantity: 1 },
      ['peanut', 'tree_nut'],
    );
  });

  it('does not add dishes that violate the stored diet or are closed', async () => {
    for (const candidate of [
      { ...PANEER_BIRYANI, dish_name: 'Chicken Biryani', veg_type: 'nonveg' as const },
      { ...PANEER_BIRYANI, restaurant_is_open: false },
    ]) {
      setMenuResults({ candidates: [candidate] });
      const response = await request(app)
        .post('/api/chat')
        .set('Authorization', `Bearer ${tokenFor(USER_A)}`)
        .send({ message: `order ${candidate.dish_name.toLowerCase()}` });

      expect(response.status).toBe(409);
      expect(response.body.error).toBe('DISH_UNAVAILABLE_OR_RESTRICTED');
      expect(mocks.addCartItem).not.toHaveBeenCalled();
    }
  });

  it('rejects malformed or out-of-range budgets rather than silently ignoring them', async () => {
    setMenuResults();

    const response = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`)
      .send({ message: 'order paneer biryani under 300.123' });

    expect(response.status).toBe(400);
    expect(response.body.error).toBe('Invalid budget');
    expect(mocks.addCartItem).not.toHaveBeenCalled();
  });

  it('does not auto-add broad requests; it recommends safe options and asks the user to choose', async () => {
    setMenuResults();

    const response = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`)
      .send({ message: 'order something spicy under 300, vegetarian' });

    expect(response.status).toBe(200);
    expect(response.body.intent).toBe('clarify');
    expect(response.body.data.candidates[0].dish_id).toBe('D001');
    expect(mocks.addCartItem).not.toHaveBeenCalled();
  });

  it('allows only a bare affirmation to place a pending order and requires the second high-value confirmation', async () => {
    const firstPreview = { confirmation_id: PREVIEW_ID, total: 2500 };
    const secondPreview = { confirmation_id: SECOND_PREVIEW_ID, total: 2500 };
    mocks.getPendingPreview
      .mockResolvedValueOnce(firstPreview)
      .mockResolvedValueOnce(secondPreview);
    mocks.placeOrder
      .mockResolvedValueOnce({ reconfirm: secondPreview })
      .mockResolvedValueOnce({
        order_id: ORDER_ID,
        status: 'PLACED',
        total: 2500,
        eta_minutes: 30,
      });

    const first = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`)
      .send({ message: 'yes' });
    expect(first.status).toBe(200);
    expect(first.body.reply).toContain('confirm once more');
    expect(mocks.placeOrder).toHaveBeenNthCalledWith(1, USER_A, PREVIEW_ID);

    const second = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`)
      .send({ message: 'confirm' });
    expect(second.status).toBe(200);
    expect(second.body.data.order_id).toBe(ORDER_ID);
    expect(mocks.placeOrder).toHaveBeenNthCalledWith(2, USER_A, SECOND_PREVIEW_ID);
  });

  it('does not treat an affirmation with an edit as consent', async () => {
    mocks.getCart.mockResolvedValue({ restaurant: null, items: [], total: 0, version: 0 });

    const response = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`)
      .send({ message: 'yes but make it two' });

    expect(response.status).toBe(200);
    expect(response.body.intent).toBe('clarify');
    expect(mocks.placeOrder).not.toHaveBeenCalled();
    expect(mocks.setQuantity).not.toHaveBeenCalled();
  });

  it('routes cart edits through the authenticated user cart service', async () => {
    mocks.getCart.mockResolvedValue(CART);
    mocks.setQuantity.mockResolvedValue({
      ...CART,
      items: [{ ...CART.items[0], quantity: 2, subtotal: 500 }],
      total: 500,
    });

    const response = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`)
      .send({ message: 'make it two' });

    expect(response.status).toBe(200);
    expect(mocks.getCart).toHaveBeenCalledWith(USER_A);
    expect(mocks.setQuantity).toHaveBeenCalledWith(USER_A, 'D001', 2);
  });

  it('starts checkout through the order preview service without placing an order', async () => {
    mocks.createPreview.mockResolvedValue(PREVIEW);

    const response = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`)
      .send({ message: 'checkout under 500' });

    expect(response.status).toBe(200);
    expect(response.body.data.preview.confirmation_id).toBe(PREVIEW_ID);
    expect(mocks.createPreview).toHaveBeenCalledWith(USER_A, 500);
    expect(mocks.placeOrder).not.toHaveBeenCalled();
  });

  it('rejects user-supplied identity and unknown fields', async () => {
    const response = await request(app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`)
      .send({ message: 'order paneer biryani', user_id: USER_B });

    expect(response.status).toBe(400);
    expect(mocks.poolQuery).not.toHaveBeenCalled();
    expect(mocks.addCartItem).not.toHaveBeenCalled();
  });

  it('requires a verified token', async () => {
    const response = await request(app).post('/api/chat').send({ message: 'view cart' });
    expect(response.status).toBe(401);
    expect(mocks.poolQuery).not.toHaveBeenCalled();
  });
});
