export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';

export type UserProfile = {
  id: string;
  email: string;
  address: string;
  city: string;
  lat: number | null;
  lng: number | null;
  diet: Diet;
  allergens: string[];
  budget: number;
};

export type ProfileUpdate = Omit<UserProfile, 'id' | 'email'>;

export type Restaurant = {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  rating: string | number | null;
  is_open: boolean;
  price_band: string | null;
  open_hours: string | null;
};

export type MenuDish = {
  id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number | null;
};

export type MenuResponse = {
  restaurant: { id: string; name: string; cuisine: string; is_open: boolean };
  dishes: MenuDish[];
  hidden_count: number;
};

export type Cart = {
  restaurant: { id: string; name: string; cuisine: string; is_open: boolean } | null;
  items: Array<{
    dish_id: string;
    name: string;
    quantity: number;
    unit_price: number;
    subtotal: number;
  }>;
  total: number;
  version: number;
};

export type OrderPreview = {
  confirmation_id: string;
  expires_at: string;
  restaurant_id: string;
  address: string;
  items: Array<{ dish_id: string; name: string; unit_price: number; quantity: number }>;
  total: number;
  max_total: number;
  eta_minutes: number;
  eta_is_approximate: boolean;
  requires_reconfirmation: boolean;
};

export type Order = {
  id: string;
  restaurant_id: string;
  total: number;
  address: string;
  eta_minutes: number;
  eta_minutes_remaining: number;
  status: string;
  placed_at: string;
  items: Array<{
    dish_id: string;
    name: string;
    unit_price: number;
    quantity: number;
  }>;
};

export type ChatCandidate = {
  dish_id: string;
  name: string;
  restaurant_id: string;
  restaurant_name: string;
  cuisine: string;
  price: number;
  spice_level: number;
};

export type ChatResponse = {
  intent: string;
  reply: string;
  trace?: Array<{ action: string; result?: string }>;
  data?: {
    cart?: Cart;
    preview?: OrderPreview;
    confirmation_id?: string;
    order_id?: string;
    total?: number;
    items?: OrderPreview['items'];
    address?: string;
    eta_minutes?: number;
    eta_is_approximate?: boolean;
    requires_reconfirmation?: boolean;
    max_total?: number;
    restaurant_id?: string;
    candidates?: ChatCandidate[];
  };
};

export type PlaceOrderResult =
  | { kind: 'placed'; order: { order_id: string; status: string; total: number; eta_minutes: number } }
  | { kind: 'reconfirm'; preview: OrderPreview };

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly data: unknown,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function messageFrom(data: unknown, fallback: string): string {
  if (!isRecord(data)) return fallback;
  if (typeof data.reply === 'string') return data.reply;
  if (typeof data.error === 'string') return data.error;
  return fallback;
}

export async function apiRequest<T>(
  path: string,
  init: RequestInit = {},
  acceptedStatuses: readonly number[] = [],
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }

  const response = await fetch(`/api/backend${path}`, {
    ...init,
    headers,
    cache: 'no-store',
  });
  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = { error: text };
    }
  }

  if (!response.ok && !acceptedStatuses.includes(response.status)) {
    throw new ApiError(
      response.status,
      payload,
      messageFrom(payload, `Request failed with status ${response.status}`),
    );
  }
  return payload as T;
}

export function signup(input: {
  email: string;
  password: string;
  profile: Omit<ProfileUpdate, 'address' | 'lat' | 'lng' | 'allergens'> & {
    address: string;
    lat: number | null;
    lng: number | null;
    allergens: string[];
  };
}): Promise<{ authenticated: true }> {
  return apiRequest('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function login(input: { email: string; password: string }): Promise<{ authenticated: true }> {
  return apiRequest('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function logout(): Promise<{ authenticated: false }> {
  return apiRequestDirectLogout();
}

async function apiRequestDirectLogout(): Promise<{ authenticated: false }> {
  const response = await fetch('/api/logout', { method: 'POST', cache: 'no-store' });
  if (!response.ok) {
    throw new ApiError(response.status, null, `Sign out failed with status ${response.status}`);
  }
  return response.json() as Promise<{ authenticated: false }>;
}

export function getProfile(): Promise<UserProfile> {
  return apiRequest('/api/profile');
}

export function updateProfile(input: Partial<ProfileUpdate>): Promise<UserProfile> {
  return apiRequest('/api/profile', { method: 'PATCH', body: JSON.stringify(input) });
}

export function searchRestaurants(filters: { query?: string; cuisine?: string } = {}): Promise<{ restaurants: Restaurant[] }> {
  const query = new URLSearchParams();
  if (filters.query) query.set('query', filters.query);
  if (filters.cuisine) query.set('cuisine', filters.cuisine);
  const suffix = query.size ? `?${query.toString()}` : '';
  return apiRequest(`/api/restaurants${suffix}`);
}

export function getMenu(restaurantId: string, filters: { maxPrice?: string; maxSpice?: string } = {}): Promise<MenuResponse> {
  const query = new URLSearchParams();
  if (filters.maxPrice) query.set('max_price', filters.maxPrice);
  if (filters.maxSpice) query.set('max_spice', filters.maxSpice);
  const suffix = query.size ? `?${query.toString()}` : '';
  return apiRequest(`/api/restaurants/${encodeURIComponent(restaurantId)}/menu${suffix}`);
}

export async function getCart(): Promise<Cart> {
  const response = await apiRequest<{ cart: Cart }>('/api/cart');
  return response.cart;
}

export async function addCartItem(dishId: string, quantity: number): Promise<Cart> {
  const response = await apiRequest<{ cart: Cart }>('/api/cart/items', {
    method: 'POST',
    body: JSON.stringify({ dish_id: dishId, quantity }),
  });
  return response.cart;
}

export async function setCartItemQuantity(dishId: string, quantity: number): Promise<Cart> {
  const response = await apiRequest<{ cart: Cart }>(`/api/cart/items/${encodeURIComponent(dishId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ quantity }),
  });
  return response.cart;
}

export async function removeCartItem(dishId: string): Promise<Cart> {
  const response = await apiRequest<{ cart: Cart }>(`/api/cart/items/${encodeURIComponent(dishId)}`, {
    method: 'DELETE',
  });
  return response.cart;
}

export async function clearCart(): Promise<Cart> {
  const response = await apiRequest<{ cart: Cart }>('/api/cart', { method: 'DELETE' });
  return response.cart;
}

export function createOrderPreview(maxTotal?: number): Promise<OrderPreview> {
  return apiRequest('/api/orders/preview', {
    method: 'POST',
    body: JSON.stringify(maxTotal === undefined ? {} : { max_total: maxTotal }),
  });
}

export async function getPendingPreview(): Promise<OrderPreview | null> {
  const response = await apiRequest<{ preview: OrderPreview | null }>('/api/orders/preview/pending');
  return response.preview;
}

export async function placeOrder(confirmationId: string): Promise<PlaceOrderResult> {
  const result = await apiRequest<
    | { order_id: string; status: string; total: number; eta_minutes: number }
    | ({ error: string } & OrderPreview)
  >(
    '/api/orders',
    { method: 'POST', body: JSON.stringify({ confirmation_id: confirmationId }) },
    [409],
  );
  if ('error' in result) {
    if (result.error === 'RECONFIRM_REQUIRED') {
      return { kind: 'reconfirm', preview: result };
    }
    throw new ApiError(409, result, messageFrom(result, 'Order could not be placed'));
  }
  return { kind: 'placed', order: result };
}

export function getOrders(): Promise<{ orders: Order[] }> {
  return apiRequest('/api/orders');
}

export function getOrder(orderId: string): Promise<{ order: Order }> {
  return apiRequest(`/api/orders/${encodeURIComponent(orderId)}`);
}

export function sendChatMessage(message: string): Promise<ChatResponse> {
  return apiRequest('/api/chat', {
    method: 'POST',
    body: JSON.stringify({ message }),
  });
}
