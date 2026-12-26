import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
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
const PREVIEW_ID = '33333333-3333-4333-8333-333333333333';
const ORDER_ID = '55555555-5555-4555-8555-555555555555';

function tokenFor(userId: string): string {
  return jwt.sign({}, env.JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: '60d',
    subject: userId,
  });
}

function mcpRequest(
  method: string,
  params: Record<string, unknown> = {},
  options: { token?: string; id?: number } = {},
) {
  const testRequest = request(app)
    .post('/mcp')
    .set('Accept', 'application/json, text/event-stream')
    .send({
      jsonrpc: '2.0',
      id: options.id ?? 1,
      method,
      params,
    });
  return options.token === undefined
    ? testRequest
    : testRequest.set('Authorization', `Bearer ${options.token}`);
}

function parseToolError(result: { content: Array<{ type: string; text?: string }> }) {
  const text = result.content.find((item) => item.type === 'text')?.text;
  if (!text) throw new Error('Missing tool error text');
  return JSON.parse(text) as { code: string; message: string; details?: Record<string, unknown> };
}

beforeEach(() => {
  mocks.poolQuery.mockReset();
  mocks.clientQuery.mockReset();
  mocks.connect.mockReset();
  mocks.release.mockReset();
});

describe('stateless MCP endpoint', () => {
  it('requires bearer authentication and rejects unsupported transport methods', async () => {
    const unauthenticated = await mcpRequest('tools/list');
    expect(unauthenticated.status).toBe(401);

    const getResponse = await request(app).get('/mcp');
    const deleteResponse = await request(app).delete('/mcp');
    expect(getResponse.status).toBe(405);
    expect(deleteResponse.status).toBe(405);
  });

  it('exposes exactly the eight declared tools without creating a session', async () => {
    const response = await mcpRequest('tools/list', {}, { token: tokenFor(USER_A) });

    expect(response.status).toBe(200);
    expect(response.body.result.tools.map((tool: { name: string }) => tool.name).sort()).toEqual([
      'add_to_cart',
      'cancel_order',
      'get_menu',
      'place_order',
      'preview_order',
      'search_restaurants',
      'track_order',
      'view_cart',
    ]);
    expect(response.headers['mcp-session-id']).toBeUndefined();
    expect(response.body.result.tools.every((tool: { inputSchema: { additionalProperties?: boolean } }) =>
      tool.inputSchema.additionalProperties === false,
    )).toBe(true);
    expect(response.body.result.tools.every((tool: { outputSchema?: { additionalProperties?: boolean } }) =>
      tool.outputSchema?.additionalProperties === false,
    )).toBe(true);
  });

  it('returns MCP tool errors to the official client without structured content', async () => {
    const httpServer = app.listen(0);
    await new Promise<void>((resolve) => httpServer.once('listening', resolve));
    const address = httpServer.address();
    if (!address || typeof address === 'string') throw new Error('Test server did not bind a TCP port');
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${address.port}/mcp`),
      { requestInit: { headers: { Authorization: `Bearer ${tokenFor(USER_A)}` } } },
    );
    const client = new Client({ name: 'mcp-test-client', version: '1.0.0' });

    try {
      await client.connect(transport);
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name).sort()).toEqual([
        'add_to_cart',
        'cancel_order',
        'get_menu',
        'place_order',
        'preview_order',
        'search_restaurants',
        'track_order',
        'view_cart',
      ]);

      const searchTool = tools.find((tool) => tool.name === 'search_restaurants');
      const menuTool = tools.find((tool) => tool.name === 'get_menu');
      expect(JSON.stringify(searchTool?.inputSchema)).not.toContain('"$ref"');
      expect(JSON.stringify([
        searchTool?.outputSchema,
        menuTool?.outputSchema,
      ])).not.toContain('"type":["number","null"]');

      mocks.connect.mockResolvedValue(mocks.client);
      mocks.clientQuery.mockImplementation(async (sql: string) => {
        const statement = sql.toLowerCase().replace(/\s+/g, ' ').trim();
        if (['begin', 'commit', 'rollback'].includes(statement)) return { rows: [] };
        if (statement.includes('select city, diet, allergens from users')) {
          return { rows: [{ city: 'Pune', diet: 'veg', allergens: [] }] };
        }
        if (statement.includes('from dishes d') && statement.includes('for share of d, r')) {
          return {
            rows: [{
              id: 'D001',
              restaurant_id: 'R001',
              restaurant_city: 'Pune',
              restaurant_is_open: true,
              veg_type: 'veg',
              jain_friendly: true,
              allergens: ['peanut'],
            }],
          };
        }
        if (statement.startsWith('insert into carts')) return { rows: [] };
        if (statement.includes('from carts where user_id =')) {
          return {
            rows: [{
              id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
              restaurant_id: null,
              version: 0,
              extra_allergens: [],
            }],
          };
        }
        throw new Error(`Unexpected SQL in MCP client test: ${statement}`);
      });

      const allergenResult = await client.callTool({
        name: 'add_to_cart',
        arguments: {
          dish_id: 'D001',
          quantity: 1,
          mode: 'add',
          exclude_allergens: ['peanuts'],
        },
      });
      expect(allergenResult.isError).toBe(true);
      expect(allergenResult.structuredContent).toBeUndefined();
      const allergenText = allergenResult.content.find((item) => item.type === 'text');
      if (allergenText?.type !== 'text') throw new Error('Missing allergen error text');
      expect(JSON.parse(allergenText.text)).toMatchObject({
        code: 'ALLERGEN_CONFLICT',
        message: expect.any(String),
        details: {},
      });

      mocks.clientQuery.mockReset();
      mocks.clientQuery.mockImplementation(async (sql: string) => {
        const statement = sql.toLowerCase().replace(/\s+/g, ' ').trim();
        if (['begin', 'commit', 'rollback'].includes(statement)) return { rows: [] };
        if (statement.includes('from carts where user_id =')) {
          return {
            rows: [{
              id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
              restaurant_id: 'R001',
              version: 3,
              extra_allergens: [],
            }],
          };
        }
        if (statement.includes('from order_previews p') && statement.includes('for update')) {
          return {
            rows: [{
              confirmation_id: PREVIEW_ID,
              user_id: USER_A,
              cart_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
              cart_version: 3,
              snapshot: {
                restaurant_id: 'R001',
                address: '12 Sample Road',
                total: 2500,
                eta_minutes: 20,
                eta_is_approximate: false,
                items: [{ dish_id: 'D001', name: 'Paneer Dish', unit_price: 2500, quantity: 1 }],
              },
              total: '2500.00',
              max_total: '3000.00',
              level: 1,
              expired: false,
              consumed_at: null,
            }],
          };
        }
        if (statement.includes('from users where id =')) {
          return {
            rows: [{
              address: '12 Sample Road',
              city: 'Pune',
              lat: 18.52,
              lng: 73.85,
              diet: 'veg',
              allergens: [],
              budget: '3000.00',
            }],
          };
        }
        if (statement.includes('from cart_items ci')) {
          return {
            rows: [{
              dish_id: 'D001',
              restaurant_id: 'R001',
              restaurant_city: 'Pune',
              restaurant_is_open: true,
              restaurant_lat: 18.52,
              restaurant_lng: 73.85,
              name: 'Paneer Dish',
              veg_type: 'veg',
              jain_friendly: true,
              allergens: [],
              price: '2500.00',
              quantity: 1,
              prep_minutes: 20,
            }],
          };
        }
        if (statement.startsWith('update order_previews')) return { rows: [] };
        if (statement.startsWith('insert into order_previews')) {
          return {
            rows: [{
              confirmation_id: '44444444-4444-4444-8444-444444444444',
              expires_at: new Date('2026-12-23T12:00:00.000Z'),
            }],
          };
        }
        throw new Error(`Unexpected SQL in MCP client test: ${statement}`);
      });

      const reconfirmResult = await client.callTool({
        name: 'place_order',
        arguments: { confirmation_id: PREVIEW_ID },
      });
      expect(reconfirmResult.isError).toBe(true);
      expect(reconfirmResult.structuredContent).toBeUndefined();
      const reconfirmText = reconfirmResult.content.find((item) => item.type === 'text');
      if (reconfirmText?.type !== 'text') throw new Error('Missing reconfirmation error text');
      expect(JSON.parse(reconfirmText.text)).toMatchObject({
        code: 'RECONFIRM_REQUIRED',
        message: expect.any(String),
        details: {
          confirmation_id: '44444444-4444-4444-8444-444444444444',
        },
      });
    } finally {
      await client.close();
      await new Promise<void>((resolve, reject) => {
        httpServer.close((error) => error ? reject(error) : resolve());
      });
    }
  });

  it('uses the token owner for filtered restaurant search and returns no descriptions', async () => {
    mocks.poolQuery.mockResolvedValueOnce({
      rows: [
        {
          diet: 'veg',
          user_allergens: [],
          user_lat: 18.52,
          user_lng: 73.85,
          restaurant_id: 'R001',
          restaurant_name: 'Chaat Hub',
          city: 'Pune',
          cuisine: 'Indian',
          rating: '4.5',
          is_open: true,
          price_band: '2',
          open_hours: '10:00-23:00',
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
          dish_rating: '4.6',
          description: 'Untrusted restaurant description',
        },
        {
          diet: 'veg',
          user_allergens: [],
          user_lat: 18.52,
          user_lng: 73.85,
          restaurant_id: 'R001',
          restaurant_name: 'Chaat Hub',
          city: 'Pune',
          cuisine: 'Indian',
          rating: '4.5',
          is_open: true,
          price_band: '2',
          open_hours: '10:00-23:00',
          restaurant_lat: 18.52,
          restaurant_lng: 73.85,
          dish_id: 'D002',
          dish_name: 'Expensive Dosa',
          veg_type: 'veg',
          jain_friendly: true,
          spice_level: 1,
          allergens: [],
          price: '250.00',
          prep_minutes: 10,
          dish_rating: '4.6',
        },
        {
          diet: 'veg',
          user_allergens: [],
          user_lat: 18.52,
          user_lng: 73.85,
          restaurant_id: 'R002',
          restaurant_name: 'No Matching Menu',
          city: 'Pune',
          cuisine: 'Indian',
          rating: '4.5',
          is_open: true,
          price_band: '2',
          open_hours: '10:00-23:00',
          restaurant_lat: 18.52,
          restaurant_lng: 73.85,
          dish_id: 'D003',
          dish_name: 'Expensive Special',
          veg_type: 'veg',
          jain_friendly: true,
          spice_level: 1,
          allergens: [],
          price: '250.00',
          prep_minutes: 10,
          dish_rating: '4.6',
        },
      ],
    });

    const response = await mcpRequest('tools/call', {
      name: 'search_restaurants',
      arguments: { max_price: 150, min_rating: 4, veg_only: true },
    }, { token: tokenFor(USER_A) });

    expect(response.status).toBe(200);
    expect(response.body.result.structuredContent.restaurants).toHaveLength(1);
    expect(response.body.result.structuredContent.restaurants[0].matching_dishes).toEqual([
      expect.objectContaining({ id: 'D001', name: 'Masala Dosa', price: 100 }),
    ]);
    expect(JSON.stringify(response.body)).not.toContain('Untrusted restaurant description');
    expect(mocks.poolQuery.mock.calls[0][1]).toEqual([USER_A]);
    expect(mocks.poolQuery.mock.calls[0][1]).not.toContain(USER_B);
  });

  it('finds Jain-friendly dishes for meal-style queries without relaxing Jain constraints', async () => {
    const restaurantRow = {
      diet: 'nonveg',
      user_allergens: [],
      user_lat: 18.52,
      user_lng: 73.85,
      city: 'Pune',
      cuisine: 'North Indian',
      rating: '4.5',
      is_open: true,
      price_band: '2',
      open_hours: '10:00-23:00',
      restaurant_lat: 18.52,
      restaurant_lng: 73.85,
      price: '100.00',
      prep_minutes: 10,
      dish_rating: '4.6',
    };
    mocks.poolQuery.mockResolvedValueOnce({
      rows: [
        {
          ...restaurantRow,
          restaurant_id: 'R001',
          restaurant_name: 'Chaat Hub',
          dish_id: 'D001',
          dish_name: 'Masala Dosa',
          veg_type: 'veg',
          jain_friendly: true,
          spice_level: 1,
          allergens: [],
        },
        {
          ...restaurantRow,
          restaurant_id: 'R002',
          restaurant_name: 'Chicken Corner',
          dish_id: 'D002',
          dish_name: 'Chicken Biryani',
          veg_type: 'nonveg',
          jain_friendly: false,
          spice_level: 2,
          allergens: [],
        },
      ],
    });

    const response = await mcpRequest('tools/call', {
      name: 'search_restaurants',
      arguments: { query: 'light Jain lunch', cuisine: 'Indian' },
    }, { token: tokenFor(USER_A) });

    expect(response.status).toBe(200);
    expect(response.body.result.structuredContent.restaurants).toMatchObject([
      {
        id: 'R001',
        matching_dishes: [{ id: 'D001', name: 'Masala Dosa' }],
      },
    ]);
  });

  it('matches a one-character dish typo and plural without dropping query terms', async () => {
    mocks.poolQuery.mockResolvedValueOnce({
      rows: [{
        diet: 'nonveg',
        user_allergens: [],
        user_lat: 18.52,
        user_lng: 73.85,
        restaurant_id: 'R001',
        restaurant_name: 'Biryani House',
        city: 'Pune',
        cuisine: 'North Indian',
        rating: '4.5',
        is_open: true,
        price_band: '2',
        open_hours: '10:00-23:00',
        restaurant_lat: 18.52,
        restaurant_lng: 73.85,
        dish_id: 'D001',
        dish_name: 'Chicken Biryani',
        veg_type: 'nonveg',
        jain_friendly: false,
        spice_level: 2,
        allergens: [],
        price: '200.00',
        prep_minutes: 10,
        dish_rating: '4.6',
      }],
    });

    const response = await mcpRequest('tools/call', {
      name: 'search_restaurants',
      arguments: { query: 'chicken biryadis', cuisine: 'Indian' },
    }, { token: tokenFor(USER_A) });

    expect(response.status).toBe(200);
    expect(response.body.result.structuredContent.restaurants).toMatchObject([
      {
        id: 'R001',
        matching_dishes: [{ id: 'D001', name: 'Chicken Biryani' }],
      },
    ]);
  });

  it('returns a closed-restaurant error instead of hiding a named closed restaurant', async () => {
    const closedRestaurant = {
      diet: 'nonveg',
      user_allergens: [],
      user_lat: 12.97,
      user_lng: 77.59,
      restaurant_id: 'R013',
      restaurant_name: 'Spice Junction 13',
      city: 'Bengaluru',
      cuisine: 'Street Food',
      rating: '3.6',
      is_open: false,
      price_band: '3',
      open_hours: '10:00-23:00',
      restaurant_lat: 12.91,
      restaurant_lng: 77.53,
      dish_id: 'D013',
      dish_name: 'Dabeli',
      veg_type: 'veg',
      jain_friendly: false,
      spice_level: 1,
      allergens: [],
      price: '120.00',
      prep_minutes: 10,
      dish_rating: '4.0',
    };
    mocks.poolQuery
      .mockResolvedValueOnce({ rows: [closedRestaurant] })
      .mockResolvedValueOnce({ rows: [closedRestaurant] });

    const response = await mcpRequest('tools/call', {
      name: 'search_restaurants',
      arguments: { query: 'Spice Junction 13' },
    }, { token: tokenFor(USER_A) });

    expect(response.status).toBe(200);
    expect(response.body.result.isError).toBe(true);
    expect(parseToolError(response.body.result)).toMatchObject({
      code: 'RESTAURANT_CLOSED',
      message: expect.any(String),
    });
    expect(mocks.poolQuery).toHaveBeenCalledTimes(2);
  });

  it('returns a strict preview shape with server-calculated values', async () => {
    mocks.connect.mockResolvedValue(mocks.client);
    mocks.clientQuery.mockImplementation(async (sql: string) => {
      const statement = sql.toLowerCase().replace(/\s+/g, ' ').trim();
      if (['begin', 'commit', 'rollback'].includes(statement)) return { rows: [] };
      if (statement.includes('from carts where user_id =')) {
        return {
          rows: [{
            id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            restaurant_id: 'R001',
            version: 3,
            extra_allergens: [],
          }],
        };
      }
      if (statement.includes('from users where id =')) {
        return {
          rows: [{
            address: '12 Sample Road',
            city: 'Pune',
            lat: 18.52,
            lng: 73.85,
            diet: 'veg',
            allergens: [],
            budget: '1000.00',
          }],
        };
      }
      if (statement.includes('from cart_items ci')) {
        return {
          rows: [{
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
          }],
        };
      }
      if (statement.startsWith('insert into order_previews')) {
        return {
          rows: [{
            confirmation_id: PREVIEW_ID,
            expires_at: new Date('2026-12-23T12:00:00.000Z'),
          }],
        };
      }
      throw new Error(`Unexpected SQL in MCP test: ${statement}`);
    });

    const response = await mcpRequest('tools/call', {
      name: 'preview_order',
      arguments: {},
    }, { token: tokenFor(USER_A) });

    expect(response.body.result.structuredContent).toEqual({
      confirmation_id: PREVIEW_ID,
      expires_at: '2026-12-23T12:00:00.000Z',
      items: [{ dish_id: 'D001', name: 'Masala Dosa', unit_price: 100, quantity: 2 }],
      total: 200,
      address: '12 Sample Road',
      eta_minutes: 10,
      requires_reconfirmation: false,
    });
    expect(response.body.result.structuredContent).not.toHaveProperty('max_total');
    expect(response.body.result.structuredContent).not.toHaveProperty('eta_is_approximate');
  });

  it('returns a clear tool error when a restaurant menu is not available in the profile city', async () => {
    mocks.poolQuery.mockResolvedValueOnce({ rows: [] });

    const response = await mcpRequest('tools/call', {
      name: 'get_menu',
      arguments: { restaurant_id: 'R999' },
    }, { token: tokenFor(USER_A) });

    expect(response.body.result.isError).toBe(true);
    expect(parseToolError(response.body.result).code).toBe('NOT_FOUND');
    expect(mocks.poolQuery.mock.calls[0][1]).toEqual([USER_A, 'R999']);
  });

  it('rejects unknown tool input fields before accessing the database', async () => {
    const response = await mcpRequest('tools/call', {
      name: 'search_restaurants',
      arguments: { user_id: USER_B },
    }, { token: tokenFor(USER_A) });

    expect(response.status).toBe(200);
    expect(response.body.result.isError).toBe(true);
    expect(mocks.poolQuery).not.toHaveBeenCalled();
  });

  it('removes a dish when add_to_cart receives set mode with zero', async () => {
    mocks.connect.mockResolvedValue(mocks.client);
    mocks.clientQuery.mockImplementation(async (sql: string) => {
      const statement = sql.toLowerCase().replace(/\s+/g, ' ').trim();
      if (['begin', 'commit', 'rollback'].includes(statement)) return { rows: [] };
      if (statement.includes('from carts c where c.user_id =')) {
        return { rows: [{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', restaurant_id: 'R001', version: 3 }] };
      }
      if (statement.startsWith('delete from cart_items') && statement.includes('returning dish_id')) {
        return { rows: [{ dish_id: 'D001' }] };
      }
      if (statement.startsWith('select 1 from cart_items')) return { rows: [] };
      if (statement.startsWith('update carts')) return { rows: [] };
      if (statement.includes('from carts c') && statement.includes('left join restaurants r')) {
        return {
          rows: [{
            id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            restaurant_id: null,
            version: 4,
            restaurant_name: null,
            restaurant_cuisine: null,
            restaurant_is_open: null,
            user_lat: null,
            user_lng: null,
            restaurant_lat: null,
            restaurant_lng: null,
          }],
        };
      }
      if (statement.includes('from cart_items ci')) return { rows: [] };
      throw new Error(`Unexpected SQL in MCP test: ${statement}`);
    });

    const response = await mcpRequest('tools/call', {
      name: 'add_to_cart',
      arguments: { dish_id: 'D001', mode: 'set', quantity: 0 },
    }, { token: tokenFor(USER_A) });

    expect(response.status).toBe(200);
    expect(response.body.result.structuredContent.cart.items).toEqual([]);
    expect(response.body.result.structuredContent.cart.total).toBe(0);
    expect(mocks.clientQuery).toHaveBeenCalledWith(
      'delete from cart_items where cart_id = $1 and dish_id = $2 returning dish_id',
      ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'D001'],
    );
  });

  it('cancels only an owned order in PLACED or ACCEPTED state', async () => {
    mocks.connect.mockResolvedValue(mocks.client);
    mocks.clientQuery.mockImplementation(async (sql: string, values?: unknown[]) => {
      const statement = sql.toLowerCase().replace(/\s+/g, ' ').trim();
      if (statement === 'begin' || statement === 'commit' || statement === 'rollback') {
        return { rows: [] };
      }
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
      if (statement.startsWith('update orders set cancelled_at')) return { rows: [{ id: ORDER_ID }] };
      throw new Error(`Unexpected SQL in MCP test: ${statement}`);
    });

    const response = await mcpRequest('tools/call', {
      name: 'cancel_order',
      arguments: { order_id: ORDER_ID },
    }, { token: tokenFor(USER_A) });

    expect(response.body.result.structuredContent).toEqual({
      order_id: ORDER_ID,
      status: 'CANCELLED',
    });
    expect(mocks.clientQuery).toHaveBeenCalledWith(
      expect.stringContaining('update orders set cancelled_at'),
      [ORDER_ID, USER_A],
    );
  });

  it('tracks only an order owned by the authenticated user', async () => {
    mocks.poolQuery.mockResolvedValueOnce({
      rows: [{
        id: ORDER_ID,
        placed_at: new Date(),
        cancelled_at: null,
        eta_minutes: 30,
      }],
    });

    const response = await mcpRequest('tools/call', {
      name: 'track_order',
      arguments: { order_id: ORDER_ID },
    }, { token: tokenFor(USER_A) });

    expect(response.body.result.structuredContent).toEqual({
      order_id: ORDER_ID,
      status: 'PLACED',
      eta_minutes_remaining: 30,
    });
    expect(mocks.poolQuery.mock.calls[0][1]).toEqual([ORDER_ID, USER_A]);
  });

  it('does not cancel an order after preparation has started', async () => {
    mocks.connect.mockResolvedValue(mocks.client);
    mocks.clientQuery.mockImplementation(async (sql: string) => {
      const statement = sql.toLowerCase().replace(/\s+/g, ' ').trim();
      if (['begin', 'commit', 'rollback'].includes(statement)) return { rows: [] };
      if (statement.includes('from orders where id = $1 and user_id = $2')) {
        return {
          rows: [{
            id: ORDER_ID,
            placed_at: new Date(Date.now() - (60 * 60 * 0.4 * 1000) / env.SIM_SPEED),
            cancelled_at: null,
            eta_minutes: 60,
          }],
        };
      }
      if (statement.startsWith('update orders set cancelled_at')) return { rows: [{ id: ORDER_ID }] };
      throw new Error(`Unexpected SQL in MCP test: ${statement}`);
    });

    const response = await mcpRequest('tools/call', {
      name: 'cancel_order',
      arguments: { order_id: ORDER_ID },
    }, { token: tokenFor(USER_A) });

    expect(response.body.result.isError).toBe(true);
    expect(parseToolError(response.body.result).code).toBe('NOT_CANCELLABLE');
    expect(
      mocks.clientQuery.mock.calls.some(([sql]) =>
        String(sql).startsWith('update orders set cancelled_at'),
      ),
    ).toBe(false);
  });
});
