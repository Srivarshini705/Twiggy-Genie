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
const RESTAURANT = {
  id: 'R001',
  name: 'Chaat Hub',
  city: 'Pune',
  cuisine: 'Indian',
  rating: '4.5',
  is_open: true,
  price_band: '2',
  open_hours: '10:00-23:00',
};
const SEARCH_ROW = {
  diet: 'veg',
  user_allergens: [],
  user_lat: 18.52,
  user_lng: 73.85,
  restaurant_id: RESTAURANT.id,
  restaurant_name: RESTAURANT.name,
  city: RESTAURANT.city,
  cuisine: RESTAURANT.cuisine,
  rating: RESTAURANT.rating,
  is_open: RESTAURANT.is_open,
  price_band: RESTAURANT.price_band,
  open_hours: RESTAURANT.open_hours,
  restaurant_lat: 18.52,
  restaurant_lng: 73.85,
  dish_id: 'D001',
  dish_name: 'Masala Dosa',
  veg_type: 'veg',
  jain_friendly: true,
  spice_level: 1,
  allergens: [],
  price: '100.00',
  prep_minutes: 10,
  dish_rating: '4.5',
};
const PROFILE = { city: 'Pune', diet: 'veg', allergens: [] };
const DISH = {
  id: 'D001',
  restaurant_id: 'R001',
  restaurant_city: 'Pune',
  restaurant_is_open: true,
  veg_type: 'veg',
  jain_friendly: true,
  allergens: [],
};
const CART_ROW = {
  id: CART_A,
  restaurant_id: 'R001',
  version: 3,
  restaurant_name: 'Chaat Hub',
  restaurant_cuisine: 'Indian',
  restaurant_is_open: true,
};
const ITEM_ROWS = [
  { dish_id: 'D001', name: 'Masala Dosa', quantity: 2, unit_price: '100.00' },
];

function tokenFor(userId: string): string {
  return jwt.sign({}, env.JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: '60d',
    subject: userId,
  });
}

function configureCartClient(options?: {
  profile?: typeof PROFILE;
  dish?: typeof DISH;
  cart?: typeof CART_ROW;
  items?: typeof ITEM_ROWS;
  itemQuantity?: number | null;
  remainingItems?: boolean;
}) {
  const profile = options?.profile ?? PROFILE;
  const dish = options?.dish ?? DISH;
  const cart = options?.cart ?? CART_ROW;
  const items = options?.items ?? ITEM_ROWS;

  mocks.connect.mockResolvedValue(mocks.client);
  mocks.clientQuery.mockImplementation(async (sql: string) => {
    const statement = sql.toLowerCase().replace(/\s+/g, ' ').trim();
    if (statement === 'begin' || statement === 'commit' || statement === 'rollback') {
      return { rows: [] };
    }
    if (statement.includes('select city, diet, allergens from users')) {
      return { rows: [profile] };
    }
    if (statement.includes('from dishes d') && statement.includes('for share of d, r')) {
      return { rows: [dish] };
    }
    if (statement.startsWith('insert into carts')) return { rows: [] };
    if (statement.includes('from carts where user_id =')) {
      return {
        rows: [
          {
            id: cart.id,
            restaurant_id: cart.restaurant_id,
            version: cart.version,
            restaurant_name: null,
            restaurant_cuisine: null,
            restaurant_is_open: null,
          },
        ],
      };
    }
    if (statement.includes('from carts c where c.user_id =')) {
      return {
        rows: [
          {
            id: cart.id,
            restaurant_id: cart.restaurant_id,
            version: cart.version,
            restaurant_name: null,
            restaurant_cuisine: null,
            restaurant_is_open: null,
          },
        ],
      };
    }
    if (statement.includes('from carts c') && statement.includes('left join restaurants r')) {
      return { rows: [cart] };
    }
    if (statement.includes('select quantity from cart_items')) {
      const quantity = options?.itemQuantity;
      return { rows: quantity ? [{ quantity }] : [] };
    }
    if (statement.startsWith('select 1 from cart_items')) {
      return { rows: options?.remainingItems ? [{ '?column?': 1 }] : [] };
    }
    if (statement.includes('from cart_items ci')) return { rows: items };
    if (statement.includes('update cart_items')) return { rows: [{ dish_id: 'D001' }] };
    if (statement.includes('delete from cart_items') && statement.includes('returning dish_id')) {
      return { rows: [{ dish_id: 'D001' }] };
    }
    if (statement.startsWith('delete from cart_items')) return { rows: [] };
    if (statement.startsWith('insert into cart_items')) return { rows: [] };
    if (statement.startsWith('update carts')) return { rows: [] };
    throw new Error(`Unexpected SQL in test: ${statement}`);
  });
}

describe('restaurant search and menu', () => {
  beforeEach(() => {
    mocks.poolQuery.mockReset();
    mocks.clientQuery.mockReset();
    mocks.connect.mockReset();
    mocks.release.mockReset();
  });

  it('searches restaurants in the authenticated user city with query filters', async () => {
    mocks.poolQuery.mockResolvedValueOnce({ rows: [SEARCH_ROW] });

    const response = await request(app)
      .get('/api/restaurants?cuisine=Indian&query=Chaat&is_open=true')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`);

    expect(response.status).toBe(200);
    expect(response.body.restaurants[0]).toMatchObject({
      id: RESTAURANT.id,
      name: RESTAURANT.name,
      city: RESTAURANT.city,
      cuisine: RESTAURANT.cuisine,
      is_open: true,
      matching_dishes: [{ id: 'D001', name: 'Masala Dosa' }],
    });
    expect(mocks.poolQuery.mock.calls[0][0]).toContain('lower(r.city) = lower(u.city)');
    expect(mocks.poolQuery.mock.calls[0][1]).toEqual([USER_A]);
    expect(mocks.poolQuery.mock.calls[0][1]).not.toContain(USER_B);
  });

  it('defaults restaurant search to open restaurants and rejects unknown filters', async () => {
    mocks.poolQuery.mockResolvedValueOnce({ rows: [] });

    const response = await request(app)
      .get('/api/restaurants')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`);

    expect(response.status).toBe(200);
    expect(mocks.poolQuery.mock.calls[0][1]).toEqual([USER_A]);

    const invalid = await request(app)
      .get(`/api/restaurants?city=${encodeURIComponent('Mumbai')}`)
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`);
    expect(invalid.status).toBe(400);
    expect(mocks.poolQuery).toHaveBeenCalledTimes(1);
  });

  it('can explicitly search for closed restaurants', async () => {
    mocks.poolQuery.mockResolvedValueOnce({
      rows: [{ ...SEARCH_ROW, is_open: false }],
    });

    const response = await request(app)
      .get('/api/restaurants?is_open=false')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`);

    expect(response.status).toBe(200);
    expect(response.body.restaurants[0].is_open).toBe(false);
    expect(mocks.poolQuery.mock.calls[0][1]).toEqual([USER_A]);
  });

  it('applies price, rating, vegetarian, and ETA filters to compatible dishes', async () => {
    mocks.poolQuery.mockResolvedValueOnce({ rows: [SEARCH_ROW] });

    const response = await request(app)
      .get('/api/restaurants?veg=true&max_price=100&min_rating=4.5&max_eta=20')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`);

    expect(response.status).toBe(200);
    expect(response.body.restaurants).toHaveLength(1);
    expect(response.body.restaurants[0].eta_minutes).toBe(10);
    expect(response.body.restaurants[0].matching_dishes).toEqual([
      expect.objectContaining({ id: 'D001', price: 100 }),
    ]);
  });

  it('filters menu dishes by the authenticated profile diet and normalized allergens', async () => {
    mocks.poolQuery.mockResolvedValueOnce({
      rows: [
        {
          user_diet: 'jain',
          user_allergens: ['nuts', 'milk'],
          restaurant_id: 'R001',
          restaurant_name: 'Chaat Hub',
          restaurant_cuisine: 'Indian',
          restaurant_is_open: true,
          dish_id: 'D001',
          dish_name: 'Safe Jain Dish',
          veg_type: 'veg',
          jain_friendly: true,
          spice_level: 1,
          allergens: [],
          price: '100.00',
          prep_minutes: 10,
          rating: '4.5',
        },
        {
          user_diet: 'jain',
          user_allergens: ['nuts', 'milk'],
          restaurant_id: 'R001',
          restaurant_name: 'Chaat Hub',
          restaurant_cuisine: 'Indian',
          restaurant_is_open: true,
          dish_id: 'D002',
          dish_name: 'Not Jain',
          veg_type: 'veg',
          jain_friendly: false,
          spice_level: 1,
          allergens: [],
          price: '100.00',
          prep_minutes: 10,
          rating: '4.5',
        },
        {
          user_diet: 'jain',
          user_allergens: ['nuts', 'milk'],
          restaurant_id: 'R001',
          restaurant_name: 'Chaat Hub',
          restaurant_cuisine: 'Indian',
          restaurant_is_open: true,
          dish_id: 'D003',
          dish_name: 'Tree Nut Dish',
          veg_type: 'veg',
          jain_friendly: true,
          spice_level: 1,
          allergens: ['tree_nut'],
          price: '100.00',
          prep_minutes: 10,
          rating: '4.5',
        },
        {
          user_diet: 'jain',
          user_allergens: ['nuts', 'milk'],
          restaurant_id: 'R001',
          restaurant_name: 'Chaat Hub',
          restaurant_cuisine: 'Indian',
          restaurant_is_open: true,
          dish_id: 'D004',
          dish_name: 'Dairy Dish',
          veg_type: 'veg',
          jain_friendly: true,
          spice_level: 1,
          allergens: ['dairy'],
          price: '100.00',
          prep_minutes: 10,
          rating: '4.5',
        },
        {
          user_diet: 'jain',
          user_allergens: ['nuts', 'milk'],
          restaurant_id: 'R001',
          restaurant_name: 'Chaat Hub',
          restaurant_cuisine: 'Indian',
          restaurant_is_open: true,
          dish_id: 'D005',
          dish_name: 'Egg Dish',
          veg_type: 'egg',
          jain_friendly: true,
          spice_level: 1,
          allergens: [],
          price: '100.00',
          prep_minutes: 10,
          rating: '4.5',
        },
      ],
    });

    const response = await request(app)
      .get('/api/restaurants/R001/menu')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`);

    expect(response.status).toBe(200);
    expect(response.body.dishes.map((dish: { id: string }) => dish.id)).toEqual(['D001']);
    expect(response.body.hidden_count).toBe(4);
    expect(mocks.poolQuery.mock.calls[0][1]).toEqual([USER_A, 'R001']);
  });

  it('rejects invalid menu query parameters', async () => {
    const response = await request(app)
      .get('/api/restaurants/R001/menu?max_spice=7')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`);

    expect(response.status).toBe(400);
    expect(mocks.poolQuery).not.toHaveBeenCalled();
  });
});

describe('cart endpoints', () => {
  beforeEach(() => {
    mocks.poolQuery.mockReset();
    mocks.clientQuery.mockReset();
    mocks.connect.mockReset();
    mocks.release.mockReset();
  });

  it('reads only the authenticated user cart', async () => {
    configureCartClient();

    const response = await request(app)
      .get('/api/cart')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`);

    expect(response.status).toBe(200);
    expect(response.body.cart.total).toBe(200);
    expect(response.body.cart.items[0].subtotal).toBe(200);
    expect(mocks.clientQuery.mock.calls[0][1]).toEqual([USER_A]);
    expect(mocks.clientQuery.mock.calls[0][1]).not.toContain(USER_B);
    expect(mocks.release).toHaveBeenCalledOnce();
  });

  it('adds a valid dish and increments the user cart version', async () => {
    configureCartClient();

    const response = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`)
      .send({ dish_id: 'D001', quantity: 2 });

    expect(response.status).toBe(200);
    expect(response.body.cart.items).toHaveLength(1);
    const profileQuery = mocks.clientQuery.mock.calls.find(([sql]) =>
      String(sql).includes('select city, diet, allergens from users'),
    );
    expect(profileQuery?.[1]).toEqual([USER_A]);
    const insertItem = mocks.clientQuery.mock.calls.find(([sql]) =>
      String(sql).startsWith('insert into cart_items'),
    );
    expect(insertItem?.[1]).toEqual([CART_A, 'D001', 2]);
    const bumpCart = mocks.clientQuery.mock.calls.find(([sql]) =>
      String(sql).includes('update carts') && String(sql).includes('extra_allergens'),
    );
    expect(bumpCart?.[1]).toEqual(['R001', [], CART_A]);
  });

  it('rejects adding a dish from a closed restaurant', async () => {
    configureCartClient({ dish: { ...DISH, restaurant_is_open: false } });

    const response = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`)
      .send({ dish_id: 'D001', quantity: 1 });

    expect(response.status).toBe(409);
    expect(response.body.error).toBe('RESTAURANT_CLOSED');
    expect(
      mocks.clientQuery.mock.calls.some(([sql]) => String(sql).startsWith('insert into cart_items')),
    ).toBe(false);
    expect(mocks.clientQuery).toHaveBeenCalledWith('rollback');
  });

  it.each([
    [
      { ...PROFILE, diet: 'veg' },
      { ...DISH, veg_type: 'egg' },
      'DIET_CONFLICT',
    ],
    [
      { ...PROFILE, allergens: ['milk'] },
      { ...DISH, allergens: ['dairy'] },
      'ALLERGEN_CONFLICT',
    ],
  ])('rejects cart items conflicting with the user profile', async (profile, dish, code) => {
    configureCartClient({ profile, dish });

    const response = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`)
      .send({ dish_id: 'D001', quantity: 1 });

    expect(response.status).toBe(409);
    expect(response.body.error).toBe(code);
    expect(
      mocks.clientQuery.mock.calls.some(([sql]) => String(sql).startsWith('insert into cart_items')),
    ).toBe(false);
  });

  it('updates only an item in the token owner cart', async () => {
    configureCartClient();

    const response = await request(app)
      .patch('/api/cart/items/D001')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`)
      .send({ quantity: 5 });

    expect(response.status).toBe(200);
    const updateItem = mocks.clientQuery.mock.calls.find(([sql]) =>
      String(sql).includes('update cart_items set quantity'),
    );
    expect(updateItem?.[1]).toEqual([5, CART_A, 'D001']);
    const lockCart = mocks.clientQuery.mock.calls.find(([sql]) =>
      String(sql).includes('from carts c where c.user_id ='),
    );
    expect(lockCart?.[1]).toEqual([USER_A]);
    expect(lockCart?.[1]).not.toContain(USER_B);
  });

  it('deletes an item and resets the restaurant when the cart becomes empty', async () => {
    configureCartClient({
      items: [],
      cart: { ...CART_ROW, restaurant_id: null, restaurant_name: null, restaurant_cuisine: null, restaurant_is_open: null },
    });

    const response = await request(app)
      .delete('/api/cart/items/D001')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`);

    expect(response.status).toBe(200);
    expect(response.body.cart.items).toEqual([]);
    expect(
      mocks.clientQuery.mock.calls.some(([sql]) =>
        String(sql).includes('set restaurant_id = null,'),
      ),
    ).toBe(true);
    expect(
      mocks.clientQuery.mock.calls.some(([sql]) => String(sql).includes("extra_allergens = '{}'")),
    ).toBe(false);
  });

  it('clears only the token owner cart', async () => {
    configureCartClient({
      items: [],
      cart: { ...CART_ROW, restaurant_id: null, restaurant_name: null, restaurant_cuisine: null, restaurant_is_open: null },
    });

    const response = await request(app)
      .delete('/api/cart')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`);

    expect(response.status).toBe(200);
    expect(response.body.cart.restaurant).toBeNull();
    expect(response.body.cart.items).toEqual([]);
    const lockCart = mocks.clientQuery.mock.calls.find(([sql]) =>
      String(sql).includes('from carts c where c.user_id ='),
    );
    expect(lockCart?.[1]).toEqual([USER_A]);
  });

  it('rejects unknown cart fields', async () => {
    const response = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${tokenFor(USER_A)}`)
      .send({ dish_id: 'D001', quantity: 1, user_id: USER_B });

    expect(response.status).toBe(400);
    expect(mocks.connect).not.toHaveBeenCalled();
  });
});
