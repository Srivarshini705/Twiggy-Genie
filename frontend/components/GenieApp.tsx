'use client';

import { DefaultChatTransport, type UIMessage } from 'ai';
import { useChat } from '@ai-sdk/react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import SafeMarkdown from './SafeMarkdown';
import { isCartOverBudget } from '../lib/chat-cart-context';
import {
  addCartItem,
  ApiError,
  clearCart,
  createOrderPreview,
  getCart,
  getMenu,
  getOrder,
  getOrders,
  getPendingPreview,
  getProfile,
  login,
  logout,
  removeCartItem,
  searchRestaurants,
  setCartItemQuantity,
  signup,
  updateProfile,
  type Cart,
  type Diet,
  type MenuDish,
  type Order,
  type OrderPreview,
  type Restaurant,
  type UserProfile,
} from '../lib/api';

type View = 'discover' | 'cart' | 'orders' | 'profile';
type ProfileDraft = {
  address: string;
  city: string;
  diet: Diet;
  allergens: string;
  budget: string;
};
type ChatTraceEntry = {
  label: string;
  status: 'success' | 'failed' | 'working';
};
const supportedCities = ['Bengaluru', 'Chennai', 'Delhi', 'Hyderabad', 'Mumbai', 'Pune'];
const commonAllergens = [
  { value: 'peanut', label: 'Peanuts' },
  { value: 'dairy', label: 'Dairy' },
  { value: 'tree_nut', label: 'Tree nuts' },
  { value: 'shellfish', label: 'Shellfish' },
  { value: 'soy', label: 'Soy' },
  { value: 'wheat', label: 'Wheat' },
  { value: 'egg', label: 'Eggs' },
  { value: 'sesame', label: 'Sesame' },
];
const emptyCart: Cart = { restaurant: null, items: [], total: 0, version: 0 };
const toolNames: Record<string, string> = {
  search_restaurants: 'Found restaurants',
  get_menu: 'Checked the menu',
  add_to_cart: 'Updated the cart',
  view_cart: 'Checked the cart',
  preview_order: 'Prepared an order preview',
  place_order: 'Placed the order',
  track_order: 'Checked order status',
  cancel_order: 'Cancelled the order',
};

function profileDraft(profile?: UserProfile): ProfileDraft {
  return {
    address: profile?.address ?? '',
    city: profile?.city ?? '',
    diet: profile?.diet ?? 'veg',
    allergens: profile?.allergens.join(', ') ?? '',
    budget: profile ? String(profile.budget) : '',
  };
}

function errorText(error: unknown): string {
  if (error instanceof ApiError && typeof error.data === 'object' && error.data !== null && 'error' in error.data) {
    switch (error.data.error) {
      case 'ALLERGEN_CONFLICT':
        return 'That dish contains an allergen you avoid.';
      case 'BUDGET_EXCEEDED':
        return 'Your cart is over your order budget.';
      case 'CART_CHANGED':
        return 'Your cart changed. Please review a fresh order preview.';
      case 'CONFIRMATION_EXPIRED':
        return 'This preview expired. Please create a new one.';
      case 'DIET_CONFLICT':
        return 'That dish does not match your food preferences.';
      case 'DIFFERENT_RESTAURANT':
        return 'Your cart has items from another restaurant.';
      case 'EMPTY_CART':
        return 'Add an item before reviewing your order.';
      case 'NOT_CANCELLABLE':
        return 'This order can no longer be cancelled.';
      case 'QUANTITY_LIMIT':
        return 'Choose a quantity of 20 or less.';
      case 'RESTAURANT_CLOSED':
        return 'This restaurant is closed right now.';
      case 'RESTAURANT_UNAVAILABLE':
        return 'This restaurant is not available in your city.';
    }
  }
  if (error instanceof Error) return error.message;
  return 'An unexpected error occurred.';
}

function profilePayload(
  draft: ProfileDraft,
  coordinates: Pick<UserProfile, 'lat' | 'lng'> = { lat: null, lng: null },
) {
  const budget = Number(draft.budget);
  if (!Number.isFinite(budget) || budget <= 0) {
    throw new Error('Enter a positive order budget.');
  }
  if (!draft.city.trim()) throw new Error('Enter your city.');
  return {
    address: draft.address.trim(),
    city: draft.city.trim(),
    lat: coordinates.lat,
    lng: coordinates.lng,
    diet: draft.diet,
    allergens: draft.allergens.split(',').map((item) => item.trim()).filter(Boolean),
    budget,
  };
}

function previewErrorText(error: unknown): string {
  if (error instanceof ApiError && typeof error.data === 'object' && error.data !== null && 'error' in error.data) {
    switch (error.data.error) {
      case 'BUDGET_EXCEEDED':
        return 'Your cart is over your order budget. Try fewer items or smaller quantities.';
      case 'RESTAURANT_CLOSED':
        return 'This restaurant is closed, so an order preview is not available.';
      case 'EMPTY_CART':
        return 'Add an item before reviewing your order.';
    }
  }
  return errorText(error);
}

export default function GenieApp() {
  const chatTransport = useMemo(
    () => new DefaultChatTransport({ api: '/api/chat' }),
    [],
  );
  const {
    messages: chatMessages,
    sendMessage: sendChat,
    setMessages: setChatMessages,
    status: chatStatus,
    error: chatError,
  } = useChat({ transport: chatTransport });
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [draft, setDraft] = useState<ProfileDraft>(profileDraft());
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [view, setView] = useState<View>('discover');
  const [booting, setBooting] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [searchText, setSearchText] = useState('');
  const [cuisine, setCuisine] = useState('');
  const [selectedRestaurant, setSelectedRestaurant] = useState<Restaurant | null>(null);
  const [menu, setMenu] = useState<MenuDish[]>([]);
  const [maxPrice, setMaxPrice] = useState('');
  const [maxSpice, setMaxSpice] = useState('');
  const [cart, setCart] = useState<Cart>(emptyCart);
  const [quantityDrafts, setQuantityDrafts] = useState<Record<string, number>>({});
  const [pendingPreview, setPendingPreview] = useState<OrderPreview | null>(null);
  const [checkoutLimit, setCheckoutLimit] = useState('');
  const [orders, setOrders] = useState<Order[]>([]);
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const [chatText, setChatText] = useState('');
  const chatRefreshPending = useRef(false);
  const handledToolCalls = useRef(new Set<string>());
  const selectedOrderId = selectedOrder?.id;

  const refreshDashboard = useCallback(async () => {
    const currentProfile = await getProfile();
    setProfile(currentProfile);
    setDraft(profileDraft(currentProfile));
    const [cartResult, restaurantResult, ordersResult, previewResult] = await Promise.all([
      getCart(),
      searchRestaurants(),
      getOrders(),
      getPendingPreview(),
    ]);
    setCart(cartResult);
    setRestaurants(restaurantResult.restaurants);
    setOrders(ordersResult.orders);
    setPendingPreview(previewResult);
  }, []);

  useEffect(() => {
    let refreshCart = false;
    let refreshPreview = false;
    for (const message of chatMessages) {
      for (const part of message.parts) {
        if (
          part.type !== 'dynamic-tool' &&
          !part.type.startsWith('tool-')
        ) {
          continue;
        }
        if (
          !('toolCallId' in part) ||
          typeof part.toolCallId !== 'string' ||
          !('state' in part) ||
          (part.state !== 'output-available' && part.state !== 'output-error') ||
          handledToolCalls.current.has(part.toolCallId)
        ) {
          continue;
        }
        handledToolCalls.current.add(part.toolCallId);
        const toolName =
          part.type === 'dynamic-tool'
            ? ('toolName' in part && typeof part.toolName === 'string' ? part.toolName : '')
            : part.type.slice('tool-'.length);
        if (toolName === 'add_to_cart' || toolName === 'view_cart') refreshCart = true;
        if (
          toolName === 'add_to_cart' &&
          'output' in part &&
          typeof part.output === 'object' &&
          part.output !== null &&
          !('isError' in part.output && part.output.isError === true)
        ) {
          // eslint-disable-next-line react-hooks/set-state-in-effect -- clear stale preview before the async refresh
          setPendingPreview(null);
          refreshPreview = true;
        }
        if (toolName === 'preview_order') refreshPreview = true;
      }
    }
    if (refreshCart) {
      void getCart()
        .then((nextCart) => {
          setCart(nextCart);
          setQuantityDrafts({});
        })
        .catch((reason: unknown) => setError(errorText(reason)));
    }
    if (refreshPreview) {
      void getPendingPreview()
        .then(setPendingPreview)
        .catch((reason: unknown) => setError(errorText(reason)));
    }
  }, [chatMessages]);

  useEffect(() => {
    if (chatStatus !== 'ready' || !chatRefreshPending.current) return;
    chatRefreshPending.current = false;
    void Promise.all([getCart(), getPendingPreview(), getOrders()])
      .then(([nextCart, nextPreview, nextOrders]) => {
        setCart(nextCart);
        setPendingPreview(nextPreview);
        setOrders(nextOrders.orders);
      })
      .catch((reason: unknown) => setError(errorText(reason)));
  }, [chatStatus]);

  useEffect(() => {
    if (view !== 'orders') return;
    let active = true;
    let refreshing = false;
    const refreshOrders = async () => {
      if (refreshing) return;
      refreshing = true;
      try {
        const [nextOrders, selected] = await Promise.all([
          getOrders(),
          selectedOrderId ? getOrder(selectedOrderId) : Promise.resolve(null),
        ]);
        if (!active) return;
        setOrders(nextOrders.orders);
        if (selected) setSelectedOrder(selected.order);
      } catch (reason) {
        if (active) setError(errorText(reason));
      } finally {
        refreshing = false;
      }
    };
    void refreshOrders();
    const intervalId = window.setInterval(() => void refreshOrders(), 5000);
    return () => {
      active = false;
      window.clearInterval(intervalId);
    };
  }, [view, selectedOrderId]);

  useEffect(() => {
    let active = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- async bootstrap updates state after network reads
    void refreshDashboard()
      .catch((reason: unknown) => {
        if (!(reason instanceof ApiError && reason.status === 401) && active) {
          setError(errorText(reason));
        }
      })
      .finally(() => {
        if (active) setBooting(false);
      });
    return () => {
      active = false;
    };
  }, [refreshDashboard]);

  function setDraftField<K extends keyof ProfileDraft>(field: K, value: ProfileDraft[K]) {
    setDraft((current) => ({ ...current, [field]: value }));
  }

  async function handleAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (authMode === 'login') {
        await login({ email, password });
      } else {
        await signup({ email, password, profile: profilePayload(draft) });
      }
      await refreshDashboard();
      setNotice(authMode === 'login' ? 'Welcome back.' : 'Your account is ready.');
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  async function handleLogout() {
    setBusy(true);
    setError('');
    try {
      await logout();
      setProfile(null);
      setCart(emptyCart);
      setRestaurants([]);
      setOrders([]);
      setPendingPreview(null);
      setSelectedRestaurant(null);
      setMenu([]);
      setChatMessages([]);
      handledToolCalls.current.clear();
      setNotice('You have signed out.');
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  async function syncCartAndPreview(nextCart: Cart) {
    setCart(nextCart);
    setQuantityDrafts({});
    setPendingPreview(null);
    if (nextCart.items.length === 0) return;
    try {
      setPendingPreview(await createOrderPreview());
    } catch (reason) {
      setError(previewErrorText(reason));
    }
  }

  async function search() {
    setBusy(true);
    setError('');
    try {
      const result = await searchRestaurants({
        query: searchText.trim() || undefined,
        cuisine: cuisine.trim() || undefined,
      });
      setRestaurants(result.restaurants);
      setSelectedRestaurant(null);
      setMenu([]);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  async function openMenu(restaurant: Restaurant) {
    setBusy(true);
    setError('');
    try {
      const result = await getMenu(restaurant.id, {
        maxPrice: maxPrice || undefined,
        maxSpice: maxSpice || undefined,
      });
      setSelectedRestaurant(restaurant);
      setMenu(result.dishes);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  async function addDish(dishId: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await syncCartAndPreview(await addCartItem(dishId, 1));
      setNotice('Added to your cart.');
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  async function updateQuantity(dishId: string) {
    const quantity = quantityDrafts[dishId] ?? cart.items.find((item) => item.dish_id === dishId)?.quantity;
    if (!quantity || quantity < 1 || quantity > 20) {
      setError('Choose a quantity between 1 and 20.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await syncCartAndPreview(await setCartItemQuantity(dishId, quantity));
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  async function deleteItem(dishId: string) {
    setBusy(true);
    setError('');
    try {
      await syncCartAndPreview(await removeCartItem(dishId));
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  async function deleteCart() {
    setBusy(true);
    setError('');
    try {
      await syncCartAndPreview(await clearCart());
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const updated = await updateProfile(
        profilePayload(draft, profile ?? { lat: null, lng: null }),
      );
      setProfile(updated);
      setDraft(profileDraft(updated));
      setNotice('Your preferences are saved.');
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  async function startCheckout() {
    const maxTotal = checkoutLimit.trim() ? Number(checkoutLimit) : undefined;
    if (maxTotal !== undefined && (!Number.isFinite(maxTotal) || maxTotal <= 0)) {
      setError('Enter a valid positive order limit or leave it blank to use your profile budget.');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const preview = await createOrderPreview(maxTotal);
      setPendingPreview(preview);
      setNotice('Review the order and confirm below. No order is placed until you confirm.');
    } catch (reason) {
      setError(previewErrorText(reason));
    } finally {
      setBusy(false);
    }
  }

  async function confirmOrder() {
    if (!pendingPreview) return;
    setError('');
    setNotice('');
    chatRefreshPending.current = true;
    try {
      await sendChat(
        { text: 'Confirm this order' },
        {
          body: {
            action: 'confirm',
            confirmation_id: pendingPreview.confirmation_id,
          },
        },
      );
    } catch (reason) {
      setError(errorText(reason));
      chatRefreshPending.current = false;
    }
  }

  async function showOrder(orderId: string) {
    setBusy(true);
    setError('');
    try {
      const result = await getOrder(orderId);
      setSelectedOrder(result.order);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  async function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const message = chatText.trim();
    if (!message) return;
    setChatText('');
    setError('');
    chatRefreshPending.current = true;
    try {
      await sendChat(
        { text: message },
        { body: { confirmation_id: pendingPreview?.confirmation_id } },
      );
    } catch (reason) {
      setError(errorText(reason));
      chatRefreshPending.current = false;
    }
  }

  function chatTextParts(message: UIMessage): string {
    return message.parts
      .filter((part) => part.type === 'text')
      .map((part) => (part.type === 'text' ? part.text : ''))
      .join('');
  }

  function chatTraceParts(message: UIMessage): ChatTraceEntry[] {
    return message.parts.flatMap((part) => {
      if (part.type !== 'dynamic-tool' && !part.type.startsWith('tool-')) return [];
      const name =
        part.type === 'dynamic-tool'
          ? ('toolName' in part && typeof part.toolName === 'string' ? part.toolName : 'tool')
          : part.type.slice('tool-'.length);
      const state = 'state' in part && typeof part.state === 'string' ? part.state : 'pending';
      const output = 'output' in part ? part.output : undefined;
      const failed =
        state === 'output-error' ||
        (typeof output === 'object' &&
          output !== null &&
          'isError' in output &&
          output.isError === true);
      const status: ChatTraceEntry['status'] = failed
        ? 'failed'
        : state === 'output-available'
          ? 'success'
          : 'working';
      const entries: ChatTraceEntry[] = [{
        label: toolNames[name] ?? name.replace(/_/g, ' '),
        status,
      }];
      if (
        state === 'output-available' &&
        name === 'add_to_cart' &&
        typeof output === 'object' &&
        output !== null &&
        'auto_preview' in output &&
        typeof output.auto_preview === 'object' &&
        output.auto_preview !== null &&
        'status' in output.auto_preview
      ) {
        entries.push({
          label: 'Prepared an order preview',
          status: output.auto_preview.status === 'ready' ? 'success' : 'failed',
        });
      }
      return entries;
    });
  }

  if (booting) {
    return <main className="loading-screen">Waking up Twiggy Genie…</main>;
  }

  if (!profile) {
    return (
      <main className="auth-page">
        <section className="landing-preview" aria-labelledby="landing-title">
          <div className="brand-mark">TG</div>
          <p className="eyebrow">YOUR FOOD, YOUR RULES</p>
          <h1 id="landing-title">Meet Twiggy Genie</h1>
          <p className="muted">A food assistant that checks your preferences before it helps you decide.</p>
          <div className="demo-card">
            <p className="demo-message">“Find me a meal that fits my diet, avoids my allergens, and stays within budget.”</p>
            <p className="demo-reply">Genie checks restaurants, menus, and your saved preferences before preparing an order preview.</p>
            <ul aria-label="Built-in safeguards">
              <li>Diet and allergen checks</li>
              <li>Budget-aware cart review</li>
              <li>Your confirmation before an order</li>
            </ul>
          </div>
        </section>
        <section className="auth-card" aria-labelledby="auth-title">
          <p className="eyebrow">WELCOME</p>
          <h2 id="auth-title">{authMode === 'login' ? 'Sign in to your account' : 'Create your account'}</h2>
          <div className="auth-toggle" role="tablist" aria-label="Account action">
            <button id="auth-tab-login" type="button" role="tab" aria-selected={authMode === 'login'} aria-controls="auth-tab-panel" className={authMode === 'login' ? 'selected' : ''} onClick={() => setAuthMode('login')}>Sign in</button>
            <button id="auth-tab-signup" type="button" role="tab" aria-selected={authMode === 'signup'} aria-controls="auth-tab-panel" className={authMode === 'signup' ? 'selected' : ''} onClick={() => setAuthMode('signup')}>Create account</button>
          </div>
          <form id="auth-tab-panel" role="tabpanel" aria-labelledby={authMode === 'login' ? 'auth-tab-login' : 'auth-tab-signup'} onSubmit={handleAuth} className="form-stack">
            <label htmlFor="auth-email">Email</label>
            <input id="auth-email" name="email" type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
            <label htmlFor="auth-password">Password</label>
            <div className="password-field">
              <input id="auth-password" name="password" type={passwordVisible ? 'text' : 'password'} autoComplete={authMode === 'login' ? 'current-password' : 'new-password'} minLength={8} required aria-describedby="password-hint" value={password} onChange={(event) => setPassword(event.target.value)} />
              <button className="quiet-button" type="button" aria-label={passwordVisible ? 'Hide password' : 'Show password'} aria-pressed={passwordVisible} onClick={() => setPasswordVisible((visible) => !visible)}>{passwordVisible ? 'Hide' : 'Show'}</button>
            </div>
            <p id="password-hint" className="password-hint">Use at least 8 characters.</p>
            {authMode === 'signup' && <ProfileFields draft={draft} setDraftField={setDraftField} />}
            <button className="primary-button" disabled={busy} type="submit">{busy ? 'Please wait…' : authMode === 'login' ? 'Sign in' : 'Create my account'}</button>
          </form>
          <Feedback error={error} notice={notice} />
        </section>
      </main>
    );
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="wordmark" href="#" onClick={() => setView('discover')}><span className="brand-mark small">TG</span> twiggy <strong>genie</strong></a>
        <div className="account-actions"><span>{profile.email}</span><button className="quiet-button" disabled={busy} onClick={() => void handleLogout()}>Sign out</button></div>
      </header>

      <section className="welcome-row">
        <div><p className="eyebrow">GOOD FOOD, THOUGHTFULLY CHOSEN</p><h1>What sounds good today?</h1><p className="muted">{profile.city} · {profile.diet} · Budget ₹{profile.budget.toFixed(2)}</p></div>
        <div className="cart-pill"><span>Cart</span><strong>₹{cart.total.toFixed(2)}</strong><small>{cart.items.length} items</small></div>
      </section>

      <Feedback error={error} notice={notice} />

      <nav className="tabs" role="tablist" aria-label="Main navigation">
        {(['discover', 'cart', 'orders', 'profile'] as const).map((tab) => (
          <button type="button" role="tab" id={`main-tab-${tab}`} aria-selected={view === tab} aria-controls="main-tab-panel" key={tab} className={view === tab ? 'active' : ''} onClick={() => setView(tab)}>
            {tab === 'discover' ? 'Discover' : tab === 'cart' ? `Cart (${cart.items.length})` : tab === 'orders' ? 'Orders' : 'Profile'}
          </button>
        ))}
      </nav>

      <div id="main-tab-panel" role="tabpanel" aria-labelledby={`main-tab-${view}`} tabIndex={0}>
      {view === 'discover' && (
        <div className="content-grid discover-grid">
          <section className="panel discover-panel">
            <div className="panel-heading"><div><p className="eyebrow">IN YOUR CITY</p><h2>Restaurants</h2></div><span className="status-dot">Open now</span></div>
            <form className="search-form" onSubmit={(event) => { event.preventDefault(); void search(); }}>
              <div className="form-field grow">
                <label htmlFor="restaurant-search">Search</label>
                <input id="restaurant-search" name="restaurant-search" placeholder="Restaurant or cuisine" value={searchText} onChange={(event) => setSearchText(event.target.value)} />
              </div>
              <div className="form-field">
                <label htmlFor="cuisine-search">Cuisine</label>
                <input id="cuisine-search" name="cuisine-search" placeholder="Any" value={cuisine} onChange={(event) => setCuisine(event.target.value)} />
              </div>
              <button className="primary-button" disabled={busy} type="submit">Search</button>
            </form>
            <div className="restaurant-list">
              {restaurants.map((restaurant) => (
                <button className={`restaurant-card ${selectedRestaurant?.id === restaurant.id ? 'chosen' : ''}`} key={restaurant.id} onClick={() => void openMenu(restaurant)}>
                  <span className="restaurant-icon">{restaurant.name.slice(0, 1).toUpperCase()}</span>
                  <span className="restaurant-info"><strong>{restaurant.name}</strong><small>{restaurant.cuisine} · {restaurant.city}</small></span>
                  <span className="rating">★ {restaurant.rating ?? '—'}</span>
                </button>
              ))}
              {restaurants.length === 0 && <p className="empty-state">No open restaurants found for those filters.</p>}
            </div>
            {selectedRestaurant && (
              <section className="menu-section">
                <div className="panel-heading"><div><p className="eyebrow">{selectedRestaurant.cuisine}</p><h3>{selectedRestaurant.name} menu</h3></div><span className={selectedRestaurant.is_open ? 'open-label' : 'closed-label'}>{selectedRestaurant.is_open ? 'Open' : 'Closed'}</span></div>
                <div className="menu-filters">
                  <div className="form-field">
                    <label htmlFor="max-price">Max price</label>
                    <input id="max-price" name="max-price" type="number" min="0" step="0.01" value={maxPrice} onChange={(event) => setMaxPrice(event.target.value)} />
                  </div>
                  <div className="form-field">
                    <label htmlFor="max-spice">Max spice</label>
                    <input id="max-spice" name="max-spice" type="number" min="0" max="5" step="1" value={maxSpice} onChange={(event) => setMaxSpice(event.target.value)} />
                  </div>
                  <button className="secondary-button" disabled={busy} onClick={() => void openMenu(selectedRestaurant)}>Apply</button>
                </div>
                {menu.map((dish) => (
                  <article className="dish-row" key={dish.id}>
                    <div className={`diet-marker ${dish.veg_type}`} aria-label={dish.veg_type} />
                    <div className="dish-info"><strong>{dish.name}</strong><small>{dish.jain_friendly ? 'Jain friendly' : dish.veg_type} · spice {dish.spice_level}/5 · {dish.prep_minutes} min</small></div>
                    <strong className="dish-price">₹{dish.price.toFixed(2)}</strong>
                    <button className="add-button" disabled={busy || !selectedRestaurant.is_open} onClick={() => void addDish(dish.id)}>Add</button>
                  </article>
                ))}
                {menu.length === 0 && <p className="empty-state">No dishes match your saved dietary/allergen profile and filters.</p>}
              </section>
            )}
          </section>

          <section className="panel assistant-panel">
            <div className="panel-heading"><div><p className="eyebrow">GENIE ASSISTANT</p><h2>Chat with Genie</h2></div><span className="assistant-spark">✦</span></div>
            <p className="muted small-copy">Ask for dishes, explore recommendations, or update your cart.</p>
            <div className="chat-log" aria-live="polite">
              {chatMessages.length === 0 && <div className="chat-empty"><span>✦</span><p>Try “show me a Jain lunch” or “order paneer biryani under 500”.</p></div>}
              {chatMessages.map((message, index) => (
                <article className={`chat-message ${message.role}`} key={message.id || `${message.role}-${index}`}>
                  {chatTextParts(message) && <SafeMarkdown>{chatTextParts(message)}</SafeMarkdown>}
                  {chatTraceParts(message).length > 0 && (
                    <details className="tool-trace">
                      <summary>What Genie did</summary>
                      <ul>
                        {chatTraceParts(message).map((entry, traceIndex) => (
                          <li key={`${entry.label}-${traceIndex}`}>
                            <span className={`trace-mark ${entry.status}`} aria-label={entry.status}>
                              {entry.status === 'success' ? '✓' : entry.status === 'failed' ? '×' : '…'}
                            </span>
                            {entry.label}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </article>
              ))}
            </div>
            {chatError && (
              <p className="error-message" role="alert">
                {/429|rate.?limit|too many requests|temporarily busy|unavailable after retry/i.test(chatError.message)
                  ? 'Genie is temporarily busy or unavailable. The assistant request was retried; please try again shortly.'
                  : 'Genie could not complete that request. Please try again.'}
              </p>
            )}
            <form className="chat-form" onSubmit={(event) => void sendMessage(event)}>
              <label className="visually-hidden" htmlFor="chat-message">Message Genie</label>
              <input id="chat-message" name="message" placeholder="Ask Genie…" value={chatText} onChange={(event) => setChatText(event.target.value)} maxLength={1000} disabled={busy || chatStatus !== 'ready'} />
              <button className="primary-button" type="submit" disabled={busy || chatStatus !== 'ready' || !chatText.trim()}>Send</button>
            </form>
          </section>

          <LiveCartPanel
            cart={cart}
            budget={profile.budget}
            quantityDrafts={quantityDrafts}
            preview={pendingPreview}
            busy={busy || chatStatus !== 'ready'}
            onQuantityChange={(dishId, quantity) =>
              setQuantityDrafts((current) => ({ ...current, [dishId]: quantity }))
            }
            onUpdateQuantity={(dishId) => void updateQuantity(dishId)}
            onRemoveItem={(dishId) => void deleteItem(dishId)}
            onCreatePreview={() => void startCheckout()}
            onConfirm={() => void confirmOrder()}
          />
        </div>
      )}

      {view === 'cart' && (
        <section className="panel">
          <div className="panel-heading"><div><p className="eyebrow">REVIEW BEFORE YOU ORDER</p><h2>Your cart</h2></div>{cart.items.length > 0 && <button className="quiet-button danger-text" disabled={busy} onClick={() => void deleteCart()}>Clear cart</button>}</div>
          {cart.restaurant && <p className="muted">{cart.restaurant.name} · {cart.restaurant.is_open ? 'Open' : 'Closed'}</p>}
          {cart.items.length === 0 ? <p className="empty-state">Your cart is empty. Browse a restaurant to add a dish.</p> : (
            <div className="cart-list">
              {cart.items.map((item) => (
                <article className="cart-row" key={item.dish_id}>
                  <div className="dish-info"><strong>{item.name}</strong><small>₹{item.unit_price.toFixed(2)} each</small></div>
                  <label className="visually-hidden" htmlFor={`quantity-${item.dish_id}`}>Quantity for {item.name}</label>
                  <input id={`quantity-${item.dish_id}`} name={`quantity-${item.dish_id}`} type="number" min="1" max="20" value={quantityDrafts[item.dish_id] ?? item.quantity} onChange={(event) => setQuantityDrafts((current) => ({ ...current, [item.dish_id]: Number(event.target.value) }))} />
                  <strong>₹{item.subtotal.toFixed(2)}</strong>
                  <button className="secondary-button" disabled={busy} onClick={() => void updateQuantity(item.dish_id)}>Update</button>
                  <button className="quiet-button danger-text" aria-label={`Remove ${item.name}`} disabled={busy} onClick={() => void deleteItem(item.dish_id)}>Remove</button>
                </article>
              ))}
            </div>
          )}
          <div className="checkout-box">
            <div className="form-field">
              <label htmlFor="checkout-limit">One-time order limit (optional)</label>
              <input id="checkout-limit" name="checkout-limit" type="number" min="0.01" step="0.01" placeholder={`Profile budget ₹${profile.budget}`} value={checkoutLimit} onChange={(event) => setCheckoutLimit(event.target.value)} />
            </div>
            <div className="total-line"><span>Estimated total</span><strong>₹{cart.total.toFixed(2)}</strong></div>
            <button className="primary-button" disabled={busy || cart.items.length === 0} onClick={() => void startCheckout()}>Create order preview</button>
          </div>
          {pendingPreview && <OrderConfirmation preview={pendingPreview} busy={busy || chatStatus !== 'ready'} onConfirm={() => void confirmOrder()} />}
        </section>
      )}

      {view === 'orders' && (
        <div className="content-grid order-grid">
          <section className="panel">
            <div className="panel-heading"><div><p className="eyebrow">YOUR HISTORY</p><h2>Orders</h2></div><button className="secondary-button" disabled={busy} onClick={() => void getOrders().then((result) => setOrders(result.orders)).catch((reason: unknown) => setError(errorText(reason)))}>Refresh</button></div>
            {orders.length === 0 ? <p className="empty-state">Orders you place will appear here.</p> : orders.map((order) => (
              <button className="order-list-row" key={order.id} onClick={() => void showOrder(order.id)}>
                <span><strong>Order #{order.id.slice(0, 8).toUpperCase()}</strong><small>{new Date(order.placed_at).toLocaleString()}</small></span>
                <span className="order-state">{order.status}</span><strong>₹{order.total.toFixed(2)}</strong>
              </button>
            ))}
          </section>
          {selectedOrder && <section className="panel order-detail"><div className="panel-heading"><div><p className="eyebrow">ORDER DETAILS</p><h2>{selectedOrder.status}</h2></div><button className="quiet-button" onClick={() => setSelectedOrder(null)}>Close</button></div><p className="muted">ETA {selectedOrder.eta_minutes_remaining} min · delivery to {selectedOrder.address}</p>{selectedOrder.items.map((item) => <div className="order-item" key={item.dish_id}><span>{item.quantity} × {item.name}</span><strong>₹{(item.quantity * item.unit_price).toFixed(2)}</strong></div>)}<div className="total-line"><span>Total</span><strong>₹{selectedOrder.total.toFixed(2)}</strong></div></section>}
        </div>
      )}

      {view === 'profile' && (
        <section className="panel profile-panel">
          <div className="panel-heading"><div><p className="eyebrow">YOUR PREFERENCES</p><h2>Profile</h2></div></div>
          <p className="muted">Choose preferences to help Genie find meals for you.</p>
          <form className="profile-form" onSubmit={(event) => void saveProfile(event)}>
            <ProfileFields draft={draft} setDraftField={setDraftField} />
            <button className="primary-button" disabled={busy} type="submit">Save profile</button>
          </form>
        </section>
      )}
      </div>
    </main>
  );
}

function LiveCartPanel({
  cart,
  budget,
  quantityDrafts,
  preview,
  busy,
  onQuantityChange,
  onUpdateQuantity,
  onRemoveItem,
  onCreatePreview,
  onConfirm,
}: {
  cart: Cart;
  budget: number;
  quantityDrafts: Record<string, number>;
  preview: OrderPreview | null;
  busy: boolean;
  onQuantityChange: (dishId: string, quantity: number) => void;
  onUpdateQuantity: (dishId: string) => void;
  onRemoveItem: (dishId: string) => void;
  onCreatePreview: () => void;
  onConfirm: () => void;
}) {
  const overBudget = isCartOverBudget(cart.total, budget);
  return (
    <section className="panel live-cart-panel">
      <div className="panel-heading">
        <div><p className="eyebrow">YOUR ORDER</p><h2>Live cart</h2></div>
        <span>{cart.items.length} {cart.items.length === 1 ? 'item' : 'items'}</span>
      </div>
      {cart.restaurant && <p className="muted small-copy">{cart.restaurant.name}</p>}
      {cart.items.length === 0 ? (
        <p className="empty-state">Your cart is empty. Add a dish to get started.</p>
      ) : (
        <div className="live-cart-items">
          {cart.items.map((item) => (
            <article className="live-cart-item" key={item.dish_id}>
              <div className="live-cart-item-heading">
                <strong>{item.name}</strong>
                <button
                  type="button"
                  className="quiet-button danger-text"
                  aria-label={`Remove ${item.name}`}
                  disabled={busy}
                  onClick={() => onRemoveItem(item.dish_id)}
                >
                  Remove
                </button>
              </div>
              <div className="live-cart-item-controls">
                <label htmlFor={`live-quantity-${item.dish_id}`}>
                  <span className="visually-hidden">Quantity for {item.name}</span>
                  <input
                    id={`live-quantity-${item.dish_id}`}
                    name={`live-quantity-${item.dish_id}`}
                    type="number"
                    min="1"
                    max="20"
                    disabled={busy}
                    value={quantityDrafts[item.dish_id] ?? item.quantity}
                    onChange={(event) => onQuantityChange(item.dish_id, Number(event.target.value))}
                  />
                </label>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={busy}
                  onClick={() => onUpdateQuantity(item.dish_id)}
                >
                  Update
                </button>
                <strong>₹{item.subtotal.toFixed(2)}</strong>
              </div>
            </article>
          ))}
        </div>
      )}
      <div className="total-line">
        <span>Total</span>
        <strong>₹{cart.total.toFixed(2)}</strong>
      </div>
      {overBudget && cart.items.length > 0 && (
        <p className="budget-warning" role="status">
          Your cart total is over your ₹{budget.toFixed(2)} budget. Reduce quantities or remove an item to review.
        </p>
      )}
      {preview ? (
        <OrderConfirmation preview={preview} busy={busy} onConfirm={onConfirm} />
      ) : (
        <button
          type="button"
          className="primary-button live-cart-preview-button"
          disabled={busy || cart.items.length === 0 || overBudget}
          onClick={onCreatePreview}
        >
          Review order
        </button>
      )}
    </section>
  );
}

function ProfileFields({
  draft,
  setDraftField,
}: {
  draft: ProfileDraft;
  setDraftField: <K extends keyof ProfileDraft>(field: K, value: ProfileDraft[K]) => void;
}) {
  const [customAllergens, setCustomAllergens] = useState('');
  const selectedAllergens = draft.allergens.split(',').map((item) => item.trim()).filter(Boolean);

  function addCustomAllergens() {
    const additions = customAllergens.split(',').map((item) => item.trim()).filter(Boolean);
    const uniqueAllergens = new Map(
      [...selectedAllergens, ...additions].map((allergen) => [allergen.toLowerCase(), allergen]),
    );
    setDraftField('allergens', [...uniqueAllergens.values()].join(', '));
    setCustomAllergens('');
  }

  return (
    <div className="profile-fields">
      <div className="profile-field">
        <label htmlFor="delivery-address">Delivery address</label>
        <input id="delivery-address" name="address" autoComplete="street-address" value={draft.address} onChange={(event) => setDraftField('address', event.target.value)} />
      </div>
      <div className="profile-field">
        <label htmlFor="profile-city">City</label>
        <select id="profile-city" name="city" autoComplete="address-level2" required value={draft.city} onChange={(event) => setDraftField('city', event.target.value)}>
          <option value="" disabled>Select a city</option>
          {supportedCities.map((city) => <option key={city} value={city}>{city}</option>)}
        </select>
      </div>
      <div className="two-fields">
        <div className="profile-field">
          <label htmlFor="profile-diet">Diet</label>
          <select id="profile-diet" name="diet" value={draft.diet} onChange={(event) => setDraftField('diet', event.target.value as Diet)}><option value="veg">Vegetarian</option><option value="jain">Jain</option><option value="eggetarian">Eggetarian</option><option value="nonveg">Non-vegetarian</option></select>
        </div>
        <div className="profile-field">
          <label htmlFor="profile-budget">Order budget (₹)</label>
          <input id="profile-budget" name="budget" type="number" min="0.01" step="0.01" required value={draft.budget} onChange={(event) => setDraftField('budget', event.target.value)} />
        </div>
      </div>
      <fieldset className="allergen-field">
        <legend>Allergens to avoid</legend>
        <div className="allergen-chips">
          {commonAllergens.map((allergen) => {
            const selected = selectedAllergens.some((item) => item.toLowerCase() === allergen.value);
            return (
              <button key={allergen.value} type="button" className={selected ? 'allergen-chip selected' : 'allergen-chip'} aria-pressed={selected} onClick={() => {
                const next = selected
                  ? selectedAllergens.filter((item) => item.toLowerCase() !== allergen.value)
                  : [...selectedAllergens, allergen.value];
                setDraftField('allergens', next.join(', '));
              }}>{allergen.label}</button>
            );
          })}
          {selectedAllergens.filter((item) => !commonAllergens.some((allergen) => allergen.value === item.toLowerCase())).map((allergen) => (
            <button key={allergen} type="button" className="allergen-chip selected" aria-pressed="true" onClick={() => setDraftField('allergens', selectedAllergens.filter((item) => item.toLowerCase() !== allergen.toLowerCase()).join(', '))}>{allergen} ×</button>
          ))}
        </div>
        <label htmlFor="custom-allergens">Add custom allergen</label>
        <input id="custom-allergens" name="custom-allergens" placeholder="Enter allergen names, separated by commas" value={customAllergens} onChange={(event) => setCustomAllergens(event.target.value)} onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            addCustomAllergens();
          }
        }} />
        {customAllergens.trim() && <button className="secondary-button" type="button" onClick={addCustomAllergens}>Add allergen</button>}
      </fieldset>
    </div>
  );
}

function OrderConfirmation({
  preview,
  busy,
  onConfirm,
}: {
  preview: OrderPreview;
  busy: boolean;
  onConfirm: () => void;
}) {
  const secondConfirmation = preview.total > 2000 && !preview.requires_reconfirmation;
  return (
    <section className="preview-card">
      <div className="panel-heading"><div><p className="eyebrow">{secondConfirmation ? 'SECOND CONFIRMATION' : 'ORDER PREVIEW'}</p><h3>Review your order</h3></div><strong>₹{preview.total.toFixed(2)}</strong></div>
      {preview.items.map((item) => <div className="order-item" key={item.dish_id}><span>{item.quantity} × {item.name}</span><strong>₹{(item.quantity * item.unit_price).toFixed(2)}</strong></div>)}
      <p className="muted">Delivery to {preview.address} · approx. {preview.eta_minutes} min{preview.eta_is_approximate ? ' (estimated)' : ''}</p>
      {preview.total > 2000 && <p className="confirmation-note">Orders over ₹2,000 need a second confirmation.</p>}
      <button className="primary-button" disabled={busy} onClick={onConfirm}>{busy ? 'Processing…' : secondConfirmation ? 'Confirm again' : 'Confirm order'}</button>
    </section>
  );
}

function Feedback({ error, notice }: { error: string; notice: string }) {
  return (
    <>
      {error && <div className="feedback error" role="alert">{error}</div>}
      {notice && <div className="feedback success" role="status">{notice}</div>}
    </>
  );
}
