import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { addCartItemForUser, CartRuleError, getCartForUser } from '../services/cart.js';
import {
  cancelOrderForUser,
  createOrderPreviewForUser,
  OrderRuleError,
  placeOrderForUser,
  trackOrderForUser,
} from '../services/orders.js';
import { getMenuForUser, searchRestaurantsForUser } from '../services/restaurants.js';

const allergenListSchema = z.array(z.string().trim().min(1).max(64)).max(50);
const priceSchema = z.number().finite().nonnegative().max(99_999_999.99);
const spiceSchema = z.number().int().min(0).max(5);
const orderIdSchema = z.string().uuid();

const searchRestaurantsInputSchema = z.object({
  query: z.string().trim().min(1).max(100).optional(),
  cuisine: z.string().trim().min(1).max(80).optional(),
  veg_only: z.boolean().optional(),
  jain_only: z.boolean().optional(),
  max_price: priceSchema.optional(),
  min_rating: z.number().finite().min(0).max(5).optional(),
  max_eta_minutes: z.number().int().min(1).max(1440).optional(),
  max_spice: spiceSchema.optional(),
  min_spice: z.number().int().min(0).max(5).optional(),
  exclude_allergens: allergenListSchema.optional(),
  limit: z.number().int().min(1).max(50).optional(),
}).strict();

const getMenuInputSchema = z.object({
  restaurant_id: z.string().trim().min(1).max(100),
  max_price: priceSchema.optional(),
  max_spice: spiceSchema.optional(),
  exclude_allergens: allergenListSchema.optional(),
}).strict();

const addToCartInputSchema = z.object({
  dish_id: z.string().trim().min(1).max(100),
  quantity: z.number().int().min(0).max(20),
  mode: z.enum(['add', 'set']),
  replace_cart: z.boolean().optional(),
  exclude_allergens: allergenListSchema.optional(),
}).strict();

const emptyInputSchema = z.object({}).strict();
const previewOrderInputSchema = z.object({
  max_total: z.number().finite().positive().max(99_999_999.99)
    .refine((value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-8)
    .optional(),
}).strict();
const placeOrderInputSchema = z.object({ confirmation_id: z.string().uuid() }).strict();
const orderInputSchema = z.object({ order_id: orderIdSchema }).strict();

const dishSchema = z.object({
  id: z.string(),
  name: z.string(),
  veg_type: z.enum(['veg', 'egg', 'nonveg']),
  jain_friendly: z.boolean(),
  spice_level: z.number().int(),
  allergens: z.array(z.string()),
  price: z.number(),
  prep_minutes: z.number().int(),
  rating: z.number().optional(),
}).strict();
const restaurantSchema = z.object({
  id: z.string(),
  name: z.string(),
  cuisine: z.string(),
  rating: z.number().optional(),
  is_open: z.boolean(),
  eta_minutes: z.number().int().nullable(),
  matching_dishes: z.array(z.object({
    id: z.string(),
    name: z.string(),
    price: z.number(),
    rating: z.number().optional(),
    spice_level: z.number().int(),
    prep_minutes: z.number().int(),
  }).strict()),
}).strict();
const searchRestaurantsOutputSchema = z.object({
  restaurants: z.array(restaurantSchema),
}).strict();
const getMenuOutputSchema = z.object({
  restaurant: z.object({
    id: z.string(),
    name: z.string(),
    cuisine: z.string(),
    is_open: z.boolean(),
  }).strict(),
  dishes: z.array(dishSchema),
  hidden_count: z.number().int().nonnegative(),
}).strict();
const cartOutputSchema = z.object({
  cart: z.object({
    restaurant: z.object({
      id: z.string(),
      name: z.string(),
      cuisine: z.string(),
      is_open: z.boolean(),
    }).strict().nullable(),
    items: z.array(z.object({
      dish_id: z.string(),
      name: z.string(),
      quantity: z.number().int(),
      unit_price: z.number(),
      subtotal: z.number(),
    }).strict()),
    total: z.number(),
    eta_minutes: z.number().int().nullable(),
    warnings: z.array(z.string()),
  }).strict(),
}).strict();
const previewOrderOutputSchema = z.object({
  confirmation_id: z.string().uuid(),
  expires_at: z.string().datetime(),
  items: z.array(z.object({
    dish_id: z.string(),
    name: z.string(),
    unit_price: z.number(),
    quantity: z.number().int(),
  }).strict()),
  total: z.number(),
  address: z.string(),
  eta_minutes: z.number().int(),
  requires_reconfirmation: z.boolean(),
}).strict();
const placeOrderOutputSchema = z.object({
  order_id: z.string().uuid(),
  status: z.literal('PLACED'),
  total: z.number(),
  eta_minutes: z.number().int(),
}).strict();
const trackOrderOutputSchema = z.object({
  order_id: z.string().uuid(),
  status: z.enum(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED']),
  eta_minutes_remaining: z.number().int().nonnegative(),
}).strict();
const cancelOrderOutputSchema = z.object({
  order_id: z.string().uuid(),
  status: z.literal('CANCELLED'),
}).strict();
class McpToolError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

function errorMessage(code: string): string {
  const messages: Record<string, string> = {
    ALLERGEN_CONFLICT: 'That dish conflicts with the active allergen restrictions.',
    BUDGET_EXCEEDED: 'The cart total exceeds the allowed budget.',
    CART_CHANGED: 'The cart changed after the preview; create a new preview.',
    CART_ITEM_NOT_FOUND: 'That dish is not currently in the cart.',
    CART_NOT_FOUND: 'No cart is available for this user.',
    CONFIRMATION_EXPIRED: 'The preview expired; create a new preview.',
    CONFIRMATION_INVALID: 'The confirmation is invalid or was already used.',
    DIET_CONFLICT: 'That dish conflicts with the profile diet.',
    DIFFERENT_RESTAURANT: 'The cart contains another restaurant; set replace_cart to true to replace it.',
    EMPTY_CART: 'Add at least one dish before previewing an order.',
    NOT_CANCELLABLE: 'Only orders in PLACED or ACCEPTED status can be cancelled.',
    NOT_FOUND: 'The requested restaurant, dish, or order was not found.',
    PROFILE_NOT_FOUND: 'No profile is available for this user.',
    QUANTITY_LIMIT: 'A dish quantity cannot exceed 20.',
    RECONFIRM_REQUIRED: 'This order requires a second confirmation using the supplied preview.',
    RESTAURANT_CLOSED: 'The restaurant is currently closed.',
    RESTAURANT_UNAVAILABLE: 'The restaurant is not available in the profile city.',
  };
  return messages[code] ?? 'The request could not be completed.';
}

function normalizeRestaurantName(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function knownToolError(error: unknown): McpToolError | null {
  if (error instanceof McpToolError) return error;
  if (error instanceof CartRuleError || error instanceof OrderRuleError) {
    const details = error instanceof OrderRuleError ? error.details : undefined;
    return new McpToolError(error.code, errorMessage(error.code), details);
  }
  return null;
}

async function executeTool<T extends z.ZodType>(
  outputSchema: T,
  operation: () => Promise<z.output<T>>,
): Promise<CallToolResult> {
  try {
    const output = outputSchema.parse(await operation());
    return {
      content: [{ type: 'text', text: JSON.stringify(output) }],
      structuredContent: output,
    };
  } catch (error) {
    const knownError = knownToolError(error);
    if (!knownError) throw error;
    const output = {
      error: {
        code: knownError.code,
        message: knownError.message,
        details: knownError.details ?? {},
      },
    };
    return {
      isError: true,
      content: [{ type: 'text', text: JSON.stringify(output.error) }],
    };
  }
}

function cartOutput(cart: Awaited<ReturnType<typeof getCartForUser>>) {
  return {
    restaurant: cart.restaurant,
    items: cart.items,
    total: cart.total,
    eta_minutes: cart.eta_minutes,
    warnings: cart.warnings,
  };
}

export function createMcpServer(userId: string): McpServer {
  const server = new McpServer({ name: 'twiggy-genie', version: '1.0.0' });

  server.registerTool('search_restaurants', {
    description: 'Find open restaurants and compatible dishes in the authenticated profile city. Restaurant descriptions are never returned.',
    inputSchema: searchRestaurantsInputSchema,
    outputSchema: searchRestaurantsOutputSchema,
  }, (input) => executeTool(searchRestaurantsOutputSchema, async () => {
    if (input.min_spice !== undefined && input.max_spice !== undefined &&
      input.min_spice > input.max_spice) {
      throw new McpToolError('INVALID_INPUT', 'min_spice must be no greater than max_spice.');
    }
    const jainOnly = input.jain_only || /\bjain\b/i.test(input.query ?? '');
    const filters = {
      query: input.query,
      cuisine: input.cuisine,
      isOpen: true,
      vegOnly: input.veg_only,
      jainFriendlyOnly: jainOnly,
      maxPrice: input.max_price,
      minRating: input.min_rating,
      maxEtaMinutes: input.max_eta_minutes,
      maxSpice: input.max_spice,
      minSpice: input.min_spice,
      excludeAllergens: input.exclude_allergens,
    };
    const searchedRestaurants = await searchRestaurantsForUser(userId, {
      ...filters,
      limit: 50,
    });
    const restaurants = searchedRestaurants
      .filter((restaurant) => restaurant.matching_dishes.length > 0)
      .slice(0, input.limit ?? 20);
    if (restaurants.length === 0 && input.query) {
      const requestedRestaurant = normalizeRestaurantName(input.query);
      const closedRestaurants = await searchRestaurantsForUser(userId, {
        query: input.query,
        limit: 50,
      });
      if (closedRestaurants.some((restaurant) =>
        !restaurant.is_open &&
        normalizeRestaurantName(restaurant.name) === requestedRestaurant,
      )) {
        throw new McpToolError('RESTAURANT_CLOSED', errorMessage('RESTAURANT_CLOSED'));
      }
    }
    return {
      restaurants: restaurants.map((restaurant) => ({
        id: restaurant.id,
        name: restaurant.name,
        cuisine: restaurant.cuisine,
        ...(restaurant.rating === null ? {} : { rating: restaurant.rating }),
        is_open: restaurant.is_open,
        eta_minutes: restaurant.eta_minutes,
        matching_dishes: restaurant.matching_dishes.map(({ rating, ...dish }) => ({
          ...dish,
          ...(rating === null ? {} : { rating }),
        })),
      })),
    };
  }));

  server.registerTool('get_menu', {
    description: 'Get the diet- and allergen-filtered menu for a restaurant in the authenticated profile city.',
    inputSchema: getMenuInputSchema,
    outputSchema: getMenuOutputSchema,
  }, (input) => executeTool(getMenuOutputSchema, async () => {
    const menu = await getMenuForUser(userId, input.restaurant_id, {
      maxPrice: input.max_price,
      maxSpice: input.max_spice,
      excludeAllergens: input.exclude_allergens,
    });
    if (!menu) throw new McpToolError('NOT_FOUND', errorMessage('NOT_FOUND'));
    return {
      ...menu,
      dishes: menu.dishes.map(({ rating, ...dish }) => ({
        ...dish,
        ...(rating === null ? {} : { rating }),
      })),
    };
  }));

  server.registerTool('add_to_cart', {
    description: 'Add a dish or set its exact quantity. Set quantity to 0 to remove it. Prices and identity are read from the database and token.',
    inputSchema: addToCartInputSchema,
    outputSchema: cartOutputSchema,
  }, (input) => executeTool(cartOutputSchema, async () => {
    if (input.mode === 'add' && input.quantity < 1) {
      throw new McpToolError('INVALID_INPUT', 'quantity must be at least 1 when mode is add.');
    }
    const cart = await addCartItemForUser(userId, {
      dish_id: input.dish_id,
      quantity: input.quantity,
      mode: input.mode,
      replace_cart: input.replace_cart,
    }, input.exclude_allergens);
    return { cart: cartOutput(cart) };
  }));

  server.registerTool('view_cart', {
    description: 'View the authenticated user cart, including its total and ETA.',
    inputSchema: emptyInputSchema,
    outputSchema: cartOutputSchema,
  }, () => executeTool(cartOutputSchema, async () => ({
    cart: cartOutput(await getCartForUser(userId)),
  })));

  server.registerTool('preview_order', {
    description: 'Create a five-minute, single-use order preview. Present the complete preview and obtain user confirmation before place_order.',
    inputSchema: previewOrderInputSchema,
    outputSchema: previewOrderOutputSchema,
  }, (input) => executeTool(previewOrderOutputSchema, async () => {
    const preview = await createOrderPreviewForUser(userId, input.max_total);
    return {
      confirmation_id: preview.confirmation_id,
      expires_at: preview.expires_at.toISOString(),
      items: preview.items,
      total: preview.total,
      address: preview.address,
      eta_minutes: preview.eta_minutes,
      requires_reconfirmation: preview.requires_reconfirmation,
    };
  }));

  server.registerTool('place_order', {
    description: 'Place an order using an unexpired preview only after the user has explicitly confirmed it. A high-value order may require a second confirmation.',
    inputSchema: placeOrderInputSchema,
    outputSchema: placeOrderOutputSchema,
    annotations: { destructiveHint: true },
  }, (input) => executeTool(placeOrderOutputSchema, async () => {
    const result = await placeOrderForUser(userId, input.confirmation_id);
    if ('reconfirm' in result) {
      throw new McpToolError('RECONFIRM_REQUIRED', errorMessage('RECONFIRM_REQUIRED'), {
        ...result.reconfirm,
        expires_at: result.reconfirm.expires_at.toISOString(),
      });
    }
    return result;
  }));

  server.registerTool('track_order', {
    description: 'Track an order owned by the authenticated user.',
    inputSchema: orderInputSchema,
    outputSchema: trackOrderOutputSchema,
  }, (input) => executeTool(trackOrderOutputSchema, () =>
    trackOrderForUser(userId, input.order_id)));

  server.registerTool('cancel_order', {
    description: 'Cancel an order owned by the authenticated user if it is still PLACED or ACCEPTED.',
    inputSchema: orderInputSchema,
    outputSchema: cancelOrderOutputSchema,
    annotations: { destructiveHint: true },
  }, (input) => executeTool(cancelOrderOutputSchema, () =>
    cancelOrderForUser(userId, input.order_id)));

  return server;
}
