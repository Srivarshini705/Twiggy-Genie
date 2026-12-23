'use client';

import { DefaultChatTransport, type UIMessage } from 'ai';
import { useChat } from '@ai-sdk/react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import SafeMarkdown from './SafeMarkdown';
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
  lat: string;
  lng: string;
  diet: Diet;
  allergens: string;
  budget: string;
};
const emptyCart: Cart = { restaurant: null, items: [], total: 0, version: 0 };

function profileDraft(profile?: UserProfile): ProfileDraft {
  return {
    address: profile?.address ?? '',
    city: profile?.city ?? '',
    lat: profile?.lat === null || profile?.lat === undefined ? '' : String(profile.lat),
    lng: profile?.lng === null || profile?.lng === undefined ? '' : String(profile.lng),
    diet: profile?.diet ?? 'veg',
    allergens: profile?.allergens.join(', ') ?? '',
    budget: profile ? String(profile.budget) : '',
  };
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return 'An unexpected error occurred.';
}

function optionalCoordinate(value: string): number | null {
  if (!value.trim()) return null;
  const coordinate = Number(value);
  if (!Number.isFinite(coordinate)) throw new Error('Coordinates must be valid numbers.');
  return coordinate;
}

function profilePayload(draft: ProfileDraft) {
  const budget = Number(draft.budget);
  if (!Number.isFinite(budget) || budget <= 0) {
    throw new Error('Enter a positive order budget.');
  }
  if (!draft.city.trim()) throw new Error('Enter your city.');
  return {
    address: draft.address.trim(),
    city: draft.city.trim(),
    lat: optionalCoordinate(draft.lat),
    lng: optionalCoordinate(draft.lng),
    diet: draft.diet,
    allergens: draft.allergens.split(',').map((item) => item.trim()).filter(Boolean),
    budget,
  };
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
          setPendingPreview(null);
          refreshPreview = true;
        }
        if (toolName === 'preview_order') refreshPreview = true;
      }
    }
    if (refreshCart) {
      void getCart().then(setCart).catch((reason: unknown) => setError(errorText(reason)));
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
    let active = true;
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

  async function refreshCart() {
    setCart(await getCart());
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
      setCart(await addCartItem(dishId, 1));
      setNotice('Added to your cart. The backend rechecks restaurant status and dietary restrictions.');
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
      setCart(await setCartItemQuantity(dishId, quantity));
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
      setCart(await removeCartItem(dishId));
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
      setCart(await clearCart());
      setPendingPreview(null);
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
      const updated = await updateProfile(profilePayload(draft));
      setProfile(updated);
      setDraft(profileDraft(updated));
      setNotice('Profile saved. Orders are checked against these preferences at checkout.');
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
      setError(errorText(reason));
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

  function chatTraceParts(message: UIMessage): string[] {
    return message.parts.flatMap((part) => {
      if (part.type !== 'dynamic-tool' && !part.type.startsWith('tool-')) return [];
      const name =
        part.type === 'dynamic-tool'
          ? ('toolName' in part && typeof part.toolName === 'string' ? part.toolName : 'tool')
          : part.type.slice('tool-'.length);
      const state = 'state' in part && typeof part.state === 'string' ? part.state : 'pending';
      const errorText =
        'errorText' in part && typeof part.errorText === 'string'
          ? `: ${part.errorText.slice(0, 160)}`
          : '';
      let outputError = '';
      let autoPreviewTrace: string | undefined;
      if (
        state === 'output-available' &&
        'output' in part &&
        typeof part.output === 'object' &&
        part.output !== null &&
        'isError' in part.output &&
        part.output.isError === true
      ) {
        const content = 'content' in part.output ? part.output.content : undefined;
        if (Array.isArray(content)) {
          const text = content.find(
            (entry): entry is { type: 'text'; text: string } =>
              typeof entry === 'object' &&
              entry !== null &&
              'type' in entry &&
              entry.type === 'text' &&
              'text' in entry &&
              typeof entry.text === 'string',
          )?.text;
          if (text) {
            try {
              const parsed: unknown = JSON.parse(text);
              if (
                typeof parsed === 'object' &&
                parsed !== null &&
                'message' in parsed &&
                typeof parsed.message === 'string'
              ) {
                outputError = `: ${parsed.message.slice(0, 160)}`;
              }
            } catch {
              outputError = `: ${text.slice(0, 160)}`;
            }
          }
        }
      }
      if (
        state === 'output-available' &&
        name === 'add_to_cart' &&
        'output' in part &&
        typeof part.output === 'object' &&
        part.output !== null &&
        'auto_preview' in part.output &&
        typeof part.output.auto_preview === 'object' &&
        part.output.auto_preview !== null &&
        'status' in part.output.auto_preview &&
        part.output.auto_preview.status === 'unavailable'
      ) {
        const preview = part.output.auto_preview;
        const reason =
          'message' in preview && typeof preview.message === 'string'
            ? preview.message
            : 'The order preview could not be verified.';
        autoPreviewTrace = preview.status === 'ready'
          ? 'preview_order · output available'
          : `preview_order · error: ${reason.slice(0, 160)}`;
      }
      return [
        `${name} · ${state.replace(/-/g, ' ')}${errorText}${outputError}`,
        ...(autoPreviewTrace ? [autoPreviewTrace] : []),
      ];
    });
  }

  if (booting) {
    return <main className="loading-screen">Waking up Twiggy Genie…</main>;
  }

  if (!profile) {
    return (
      <main className="auth-page">
        <section className="auth-card">
          <div className="brand-mark">TG</div>
          <p className="eyebrow">YOUR FOOD, YOUR RULES</p>
          <h1>Meet Twiggy Genie</h1>
          <p className="muted">Find a meal that fits your profile. The API verifies every cart and order action.</p>
          <div className="auth-toggle" role="tablist" aria-label="Account action">
            <button type="button" className={authMode === 'login' ? 'selected' : ''} onClick={() => setAuthMode('login')}>Sign in</button>
            <button type="button" className={authMode === 'signup' ? 'selected' : ''} onClick={() => setAuthMode('signup')}>Create account</button>
          </div>
          <form onSubmit={handleAuth} className="form-stack">
            <label>Email<input type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>
            <label>Password<input type="password" autoComplete={authMode === 'login' ? 'current-password' : 'new-password'} minLength={8} required value={password} onChange={(event) => setPassword(event.target.value)} /></label>
            {authMode === 'signup' && <ProfileFields draft={draft} setDraftField={setDraftField} />}
            <button className="primary-button" disabled={busy} type="submit">{busy ? 'Please wait…' : authMode === 'login' ? 'Sign in' : 'Create my account'}</button>
          </form>
          <Feedback error={error} notice={notice} />
          <p className="fine-print">Your session token stays in an HttpOnly cookie and is sent only through the same-origin API proxy.</p>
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

      <nav className="tabs" aria-label="Main navigation">
        {(['discover', 'cart', 'orders', 'profile'] as const).map((tab) => (
          <button type="button" key={tab} className={view === tab ? 'active' : ''} onClick={() => setView(tab)}>
            {tab === 'discover' ? 'Discover' : tab === 'cart' ? `Cart (${cart.items.length})` : tab === 'orders' ? 'Orders' : 'Profile'}
          </button>
        ))}
      </nav>

      {view === 'discover' && (
        <div className="content-grid">
          <section className="panel discover-panel">
            <div className="panel-heading"><div><p className="eyebrow">IN YOUR CITY</p><h2>Restaurants</h2></div><span className="status-dot">Open now</span></div>
            <form className="search-form" onSubmit={(event) => { event.preventDefault(); void search(); }}>
              <label className="grow">Search<input placeholder="Restaurant or cuisine" value={searchText} onChange={(event) => setSearchText(event.target.value)} /></label>
              <label>Cuisine<input placeholder="Any" value={cuisine} onChange={(event) => setCuisine(event.target.value)} /></label>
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
                  <label>Max price<input type="number" min="0" step="0.01" value={maxPrice} onChange={(event) => setMaxPrice(event.target.value)} /></label>
                  <label>Max spice<input type="number" min="0" max="5" step="1" value={maxSpice} onChange={(event) => setMaxSpice(event.target.value)} /></label>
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
            <p className="muted small-copy">Ask for dishes, browse safe recommendations, or manage your cart. The backend checks your profile before changes and requires confirmation before ordering.</p>
            <div className="chat-log" aria-live="polite">
              {chatMessages.length === 0 && <div className="chat-empty"><span>✦</span><p>Try “show me a Jain lunch” or “order paneer biryani under 500”.</p></div>}
              {chatMessages.map((message, index) => (
                <article className={`chat-message ${message.role}`} key={message.id || `${message.role}-${index}`}>
                  {chatTextParts(message) && <SafeMarkdown>{chatTextParts(message)}</SafeMarkdown>}
                  {chatTraceParts(message).length > 0 && (
                    <small className="trace">Trace · {chatTraceParts(message).join(' → ')}</small>
                  )}
                </article>
              ))}
            </div>
            {chatError && (
              <p className="error-message" role="alert">
                {/429|rate.?limit|too many requests/i.test(chatError.message)
                  ? 'Genie is getting a lot of requests right now. Please try again in a moment.'
                  : 'Genie could not complete that request. Please try again.'}
              </p>
            )}
            <form className="chat-form" onSubmit={(event) => void sendMessage(event)}>
              <input aria-label="Message Genie" placeholder="Ask Genie…" value={chatText} onChange={(event) => setChatText(event.target.value)} maxLength={1000} disabled={busy || chatStatus !== 'ready'} />
              <button className="primary-button" type="submit" disabled={busy || chatStatus !== 'ready' || !chatText.trim()}>Send</button>
            </form>
            {pendingPreview && (
              <OrderConfirmation
                preview={pendingPreview}
                busy={busy || chatStatus !== 'ready'}
                onConfirm={() => void confirmOrder()}
              />
            )}
          </section>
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
                  <input aria-label={`Quantity for ${item.name}`} type="number" min="1" max="20" value={quantityDrafts[item.dish_id] ?? item.quantity} onChange={(event) => setQuantityDrafts((current) => ({ ...current, [item.dish_id]: Number(event.target.value) }))} />
                  <strong>₹{item.subtotal.toFixed(2)}</strong>
                  <button className="secondary-button" disabled={busy} onClick={() => void updateQuantity(item.dish_id)}>Update</button>
                  <button className="quiet-button danger-text" aria-label={`Remove ${item.name}`} disabled={busy} onClick={() => void deleteItem(item.dish_id)}>Remove</button>
                </article>
              ))}
            </div>
          )}
          <div className="checkout-box">
            <label>One-time order limit (optional)<input type="number" min="0.01" step="0.01" placeholder={`Profile budget ₹${profile.budget}`} value={checkoutLimit} onChange={(event) => setCheckoutLimit(event.target.value)} /></label>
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
                <span><strong>Order {order.id.slice(0, 8)}</strong><small>{new Date(order.placed_at).toLocaleString()}</small></span>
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
          <p className="muted">The backend uses these saved values for restaurant, menu, cart, and checkout guardrails.</p>
          <form className="profile-form" onSubmit={(event) => void saveProfile(event)}>
            <ProfileFields draft={draft} setDraftField={setDraftField} />
            <button className="primary-button" disabled={busy} type="submit">Save profile</button>
          </form>
        </section>
      )}
      <footer className="footer-note">Prices and eligibility are revalidated by the backend at checkout. Restaurant descriptions are not used by the assistant.</footer>
    </main>
  );
}

function ProfileFields({
  draft,
  setDraftField,
}: {
  draft: ProfileDraft;
  setDraftField: <K extends keyof ProfileDraft>(field: K, value: ProfileDraft[K]) => void;
}) {
  return (
    <div className="profile-fields">
      <label>Delivery address<input autoComplete="street-address" value={draft.address} onChange={(event) => setDraftField('address', event.target.value)} /></label>
      <label>City<input autoComplete="address-level2" required value={draft.city} onChange={(event) => setDraftField('city', event.target.value)} /></label>
      <div className="two-fields">
        <label>Latitude <span className="optional">(optional)</span><input type="number" step="any" value={draft.lat} onChange={(event) => setDraftField('lat', event.target.value)} /></label>
        <label>Longitude <span className="optional">(optional)</span><input type="number" step="any" value={draft.lng} onChange={(event) => setDraftField('lng', event.target.value)} /></label>
      </div>
      <div className="two-fields">
        <label>Diet<select value={draft.diet} onChange={(event) => setDraftField('diet', event.target.value as Diet)}><option value="veg">Vegetarian</option><option value="jain">Jain</option><option value="eggetarian">Eggetarian</option><option value="nonveg">Non-vegetarian</option></select></label>
        <label>Order budget (₹)<input type="number" min="0.01" step="0.01" required value={draft.budget} onChange={(event) => setDraftField('budget', event.target.value)} /></label>
      </div>
      <label>Allergens <span className="optional">comma-separated</span><input placeholder="peanuts, dairy" value={draft.allergens} onChange={(event) => setDraftField('allergens', event.target.value)} /></label>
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
      {preview.total > 2000 && <p className="guardrail-note">Orders over ₹2,000 require two separate confirmations. This action will not skip either step.</p>}
      <button className="primary-button" disabled={busy} onClick={onConfirm}>{busy ? 'Processing…' : secondConfirmation ? 'Confirm again and place order' : 'Confirm order'}</button>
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
