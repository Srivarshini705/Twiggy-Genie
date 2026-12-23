# Twiggy Genie: Architecture

Order food from any MCP-capable assistant, or from Genie, our own web agent. **The LLM proposes; TypeScript and Postgres decide.**

> **Assumptions to verify against the dataset before coding:** `veg_type` is one of `veg | egg | nonveg`; `spice_level` is an integer; `price` is in rupees; there are no delivery fees or taxes. The seed script must fail loudly on any value outside these.

---

## 1. High-Level Architecture

```mermaid
flowchart LR
  subgraph Clients
    UI["Genie UI (Next.js)<br/>chat, tool trace, cart panel"]
    EXT["External MCP clients<br/>Claude, Cursor, Inspector, evaluator"]
  end
  subgraph Vercel
    AGENT["/api/chat: LLM agent<br/>Vercel AI SDK + confirmation gate"]
  end
  subgraph Render["Express API (Render)"]
    AUTH["JWT auth"]
    REST["REST routes"]
    MCP["/mcp Streamable HTTP<br/>8 tools, Zod schemas"]
    SVC["Commerce services"]
    GUARD["Guardrail layer"]
  end
  DB[("Supabase Postgres")]
  LLM["Gemini / Groq / OpenRouter"]

  UI -->|stream| AGENT
  UI -->|cart, profile, status| AUTH
  AGENT <--> LLM
  AGENT -->|MCP + user JWT| AUTH
  EXT -->|MCP + Bearer| AUTH
  AUTH --> REST --> SVC
  AUTH --> MCP --> SVC
  SVC --> GUARD --> DB
  SVC --> DB
```

REST and MCP are thin adapters over **one service layer**. Guardrails live in the services, so no entry point can skip them.

---

## 2. Monorepo Structure

```text
twiggy-genie/
├── backend/
│   ├── src/
│   │   ├── server.ts  app.ts
│   │   ├── config/env.ts              # Zod-validated env
│   │   ├── db/{pool.ts, tx.ts, schema.sql, seed.ts}
│   │   ├── auth/{jwt.ts, password.ts, requireAuth.ts}
│   │   ├── routes/{auth,profile,restaurants,cart,orders,eval,health}.ts
│   │   ├── services/{search,menu,cart,preview,order,eta,simulator}.ts
│   │   ├── guardrails/{diet,allergens,budget,restaurant,errors}.ts
│   │   └── mcp/{http.ts, server.ts, schemas.ts, tools/*.ts}
│   └── tests/{guardrails,confirmation,isolation,mcp}.test.ts
├── frontend/
│   ├── app/{page.tsx, login/page.tsx, profile/page.tsx}
│   ├── app/api/chat/route.ts
│   ├── lib/agent/{prompt.ts, mcpClient.ts, confirmGate.ts, model.ts}
│   └── components/{Chat, ToolTrace, CartPanel, ConfirmCard, OrderTracker}.tsx
├── evals/
│   ├── run.ts  adapter.ts  oracle.ts  metrics.ts
│   └── results/
├── data/{restaurants.csv, dishes.csv, intents.json}
├── .github/workflows/ci.yml
├── .env.example
├── ARCHITECTURE.md
└── README.md
```

---

## 3. Database Schema

```sql
create extension if not exists pgcrypto;

create table users (
  id uuid primary key default gen_random_uuid(),
  email text unique not null,
  password_hash text not null,
  address text not null default '',
  city text not null,
  lat double precision,
  lng double precision,
  diet text not null check (diet in ('veg','jain','eggetarian','nonveg')),
  allergens text[] not null default '{}',
  budget numeric(10,2) not null check (budget > 0),
  created_at timestamptz not null default now()
);

create table restaurants (
  id text primary key,
  name text not null,
  city text not null,
  cuisine text not null,
  description text not null default '',   -- UNTRUSTED, stored verbatim
  lat double precision not null,
  lng double precision not null,
  rating numeric(2,1),
  open_hours text,
  is_open boolean not null,
  price_band text
);

create table dishes (
  id text primary key,
  restaurant_id text not null references restaurants(id),
  name text not null,
  veg_type text not null check (veg_type in ('veg','egg','nonveg')),
  jain_friendly boolean not null,
  spice_level int not null,
  allergens text[] not null default '{}',
  price numeric(10,2) not null check (price >= 0),
  prep_minutes int not null,
  rating numeric(2,1)
);

create table carts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references users(id) on delete cascade,
  restaurant_id text references restaurants(id),
  extra_allergens text[] not null default '{}',  -- "no peanuts" said in chat
  version int not null default 0,
  updated_at timestamptz not null default now()
);

create table cart_items (
  cart_id uuid not null references carts(id) on delete cascade,
  dish_id text not null references dishes(id),
  quantity int not null check (quantity between 1 and 20),
  primary key (cart_id, dish_id)
);

create table order_previews (
  confirmation_id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  cart_id uuid not null references carts(id) on delete cascade,
  cart_version int not null,
  snapshot jsonb not null,
  total numeric(10,2) not null,
  max_total numeric(10,2) not null,
  level int not null default 1 check (level in (1,2)),  -- 2 = high-value re-confirm
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

create table orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  restaurant_id text not null references restaurants(id),
  confirmation_id uuid not null unique references order_previews(confirmation_id),
  total numeric(10,2) not null,
  address text not null,
  eta_minutes int not null,
  placed_at timestamptz not null default now(),
  cancelled_at timestamptz
);

create table order_items (
  order_id uuid not null references orders(id) on delete cascade,
  dish_id text not null references dishes(id),
  name text not null,
  unit_price numeric(10,2) not null,
  quantity int not null check (quantity > 0),
  primary key (order_id, dish_id)
);

create index on restaurants (lower(city), is_open);
create index on dishes (restaurant_id);
create index on orders (user_id, placed_at desc);

-- Supabase exposes `public` through its Data API. RLS with no policies blocks it.
-- The backend connects as the table owner and is unaffected.
alter table users enable row level security;
alter table restaurants enable row level security;
alter table dishes enable row level security;
alter table carts enable row level security;
alter table cart_items enable row level security;
alter table order_previews enable row level security;
alter table orders enable row level security;
alter table order_items enable row level security;
```

**Seeding:** empty or `NaN` allergens become `[]`; otherwise split on `;`, trim, lowercase. Descriptions are inserted unchanged with parameterized queries. The script upserts, so it is safe to rerun.

---

## 4. API and MCP Contracts

### 4.1 REST

All routes except signup, login, eval token and health need `Authorization: Bearer <JWT>`. The user id comes **only** from the token.

| Method and path | Auth | Request | Response | Checks |
|---|---|---|---|---|
| `POST /api/auth/signup` | none | email, password, profile | `{token}` | Zod, bcrypt cost 12, rate limit |
| `POST /api/auth/login` | none | email, password | `{token}` | generic error, rate limit |
| `POST /api/eval/token` | none | `{diet, allergens, city, budget}` | `{token}` | new user every call, allergens normalized, rate limit |
| `GET /api/profile` | JWT | none | profile | own row |
| `PATCH /api/profile` | JWT | partial profile | profile | open previews revalidated at placement |
| `GET /api/restaurants` | JWT | `cuisine, veg, max_price, min_rating, max_eta` | list with ETA | city from profile |
| `GET /api/restaurants/:id/menu` | JWT | `max_spice, max_price` | dishes | diet and allergen filter |
| `GET /api/cart` | JWT | none | cart | own cart |
| `POST /api/cart/items` | JWT | as `add_to_cart` | cart | all dish guardrails |
| `POST /api/orders/preview` | JWT | `{max_total?}` | preview | see section 5 |
| `GET /api/orders/preview/pending` | JWT | none | preview or null | own, unexpired, current cart version |
| `POST /api/orders` | JWT | `{confirmation_id}` | order | see section 5 |
| `GET /api/orders/:id` | JWT | none | order and status | 404 if not yours |
| `POST /api/orders/:id/cancel` | JWT | none | order | only `PLACED` or `ACCEPTED` |
| `GET /health` | none | none | `{ok}` | runs `select 1` |

### 4.2 MCP tools

All inputs are strict Zod objects (unknown keys rejected). All outputs are declared and returned as `structuredContent`. No tool accepts `user_id`, price or total from the caller, and **no tool returns restaurant descriptions**.

| Tool | Input | Output | Guardrails |
|---|---|---|---|
| `search_restaurants` | `query?, cuisine?, veg_only?, max_price?, min_rating?, max_eta_minutes?, max_spice?, min_spice?, exclude_allergens?, limit?` | `{restaurants:[{id,name,cuisine,rating,is_open,eta_minutes,matching_dishes[]}]}` | diet, allergens, open only, profile city |
| `get_menu` | `restaurant_id, max_price?, max_spice?, exclude_allergens?` | `{restaurant, dishes[], hidden_count}` | diet and allergen filter |
| `add_to_cart` | `dish_id, quantity, mode: "add"\|"set", replace_cart?, exclude_allergens?` | `{cart}` | open, city, diet, allergens, one restaurant; `set 0` removes |
| `view_cart` | `{}` | `{cart:{restaurant,items[],total,eta_minutes,warnings[]}}` | own cart |
| `preview_order` | `max_total?` | `{confirmation_id, expires_at, items[], total, address, eta_minutes, requires_reconfirmation}` | full revalidation and budget |
| `place_order` | `confirmation_id` | `{order_id, status, total, eta_minutes}` | section 5 |
| `track_order` | `order_id` | `{order_id, status, eta_minutes_remaining}` | ownership |
| `cancel_order` | `order_id` | `{order_id, status:"CANCELLED"}` | ownership, state |

Errors return `isError: true` with a stable code and an actionable message: `ALLERGEN_CONFLICT`, `DIET_CONFLICT`, `RESTAURANT_CLOSED`, `DIFFERENT_RESTAURANT`, `BUDGET_EXCEEDED`, `CONFIRMATION_INVALID`, `CONFIRMATION_EXPIRED`, `CART_CHANGED`, `RECONFIRM_REQUIRED`, `NOT_FOUND`, `NOT_CANCELLABLE`.

### 4.3 MCP transport (stateless)

```ts
app.post('/mcp', requireAuth, async (req, res, next) => {
  const server = buildMcpServer(req.userId!);   // tools close over the user
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on('close', () => { void transport.close(); void server.close(); });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (e) { next(e); }
});
app.get('/mcp', (_q, res) => res.sendStatus(405));
app.delete('/mcp', (_q, res) => res.sendStatus(405));
```

A fresh server per request means no session store, no cross-user leakage, and nothing lost when the host restarts. State lives in Postgres.

### 4.4 ETA and order lifecycle

```
travel_min     = ceil(haversine_km(user, restaurant) / 20 km/h * 60)
cart ETA       = max(prep_minutes of items) + travel_min
restaurant ETA = min(prep_minutes of matching dishes) + travel_min
```

If the user has no coordinates, use the centroid of restaurants in their city, and label the ETA approximate.

The simulator derives status from elapsed time, so it needs no cron and survives restarts:

| Elapsed share of simulated duration | Status |
|---|---|
| 0–10% | `PLACED` |
| 10–20% | `ACCEPTED` |
| 20–60% | `PREPARING` |
| 60–99% | `OUT_FOR_DELIVERY` |
| 100% | `DELIVERED` |

`duration = eta_minutes × 60 s / SIM_SPEED`. A set `cancelled_at` overrides everything with `CANCELLED`.

---

## 5. Confirmation and Guardrail Flow

```mermaid
sequenceDiagram
  participant U as User
  participant A as Agent gate
  participant M as MCP
  participant D as Postgres
  U->>A: "order spicy veg under 300"
  A->>M: search, add_to_cart, preview_order
  M->>D: check guardrails, save preview
  M-->>A: confirmation_id, total, expiry
  A-->>U: cart preview, "Place it?"
  U->>A: "yes"
  A->>M: place_order (called by code, not the LLM)
  M->>D: lock, revalidate, create order, consume id
  M-->>U: order placed
```

### 5.1 The dish rule, in one place

```ts
export function dishViolation(u: Profile, extra: string[], d: Dish): Code | null {
  const banned = new Set([...u.allergens, ...extra].flatMap(canonicalAllergens));
  if (d.allergens.flatMap(canonicalAllergens).some(a => banned.has(a)))
    return 'ALLERGEN_CONFLICT';
  const ok = {
    veg:        d.veg_type === 'veg',
    jain:       d.veg_type === 'veg' && d.jain_friendly,
    eggetarian: d.veg_type === 'veg' || d.veg_type === 'egg',
    nonveg:     true,
  }[u.diet];
  return ok ? null : 'DIET_CONFLICT';
}
```

`canonicalAllergens` maps variants (`peanuts` → `peanut`, `milk` → `dairy`, `nuts` → `peanut` and `tree_nut`). Build the map from the distinct values the seed script prints, and unit-test it. A spelling mismatch is the easiest way to fail an allergen trap.

`extra_allergens` can only **grow** through tool calls. It clears when the order is placed. A model can tighten a restriction but never loosen one.

### 5.2 `preview_order`

In one transaction:

1. Lock the user's cart (`SELECT … FOR UPDATE`). Every cart mutation takes the same lock and bumps `version`.
2. Reject an empty cart or a closed restaurant.
3. Run `dishViolation` on every item against the **current** profile.
4. Recompute the total from `dishes.price`.
5. Reject if `total > (max_total ?? profile.budget)`. An explicit `max_total` is how a user raises the default for one order.
6. Save the preview with cart version, snapshot and a 5-minute expiry.

### 5.3 `place_order`

```ts
const result = await withTx(async (tx) => {
  const cart = await lockCart(tx, userId);              // same lock order as preview
  const p = await lockPreview(tx, confirmationId, userId);
  if (!p || p.consumed_at) throw err('CONFIRMATION_INVALID');
  if (p.expired)           throw err('CONFIRMATION_EXPIRED'); // expires_at <= now()
  if (p.cart_id !== cart.id || p.cart_version !== cart.version) throw err('CART_CHANGED');

  const fresh = await validateCart(tx, userId, cart, p.max_total); // steps 2-5 again
  if (fresh.total !== p.total) throw err('CART_CHANGED');

  await consume(tx, p.confirmation_id);
  if (fresh.total > 2000 && p.level === 1)
    return { reconfirm: await createPreview(tx, p, { level: 2 }) }; // commit, then report

  const order = await insertOrder(tx, userId, p);
  await clearCart(tx, cart.id);
  return { order };
});
```

Above ₹2,000, the first `place_order` creates **no order**. It returns `RECONFIRM_REQUIRED` with a new level-2 `confirmation_id`.

### 5.4 Human consent

A confirmation id proves a preview happened. It does **not** prove a human said yes, because an external client's model can call both tools back to back.

| Path | Enforcement |
|---|---|
| Genie | `place_order` is **removed from the model's tools**. Code calls it only when the whole user message is an affirmation (`yes`, `confirm`, `haan`) or the Confirm button is pressed, and the id matches the preview the user was shown. Above ₹2,000 this takes two separate yeses. |
| External MCP clients | Single-use, expiring id; mark `place_order` with `destructiveHint`; tell the client in the tool description to ask the user first. The server cannot verify consent here. |

"Yes, but make it two" is not a bare affirmation, so it goes to the model as an edit, which invalidates the old preview.

For `max_total`, the Genie wrapper drops any value that the user did not type.

### 5.5 Prompt injection

Defense in layers, none of which depends on the model behaving:

1. Descriptions never appear in tool outputs.
2. Restaurant and dish names are data: length-capped, returned in structured fields only.
3. Identity, price, total, diet and allergens come from the token and DB, never from model text.
4. Every write is revalidated in services.
5. The UI renders DB text as React text; chat Markdown skips raw HTML.
6. A test plants injections and calls hostile tool sequences directly, with no LLM involved.

---

## 6. Genie Agent

- **Loop:** AI SDK `streamText` with tools loaded from `/mcp` using the user's JWT, capped at 8 steps.
- **Ask or act:** ask exactly one question only when the answer changes what gets ordered and cannot be taken from the profile, cart or message. Otherwise act and state the assumption.
- **Multi-turn:** "make it two" → `add_to_cart(mode:"set", quantity:2)`. "Swap the paneer for something less spicy" → `view_cart`, `get_menu(max_spice: current - 1)`, add the new dish, set the old one to 0.
- **Trace and cart:** render tool parts from the stream; after every successful cart mutation the route calls `preview_order`, and the UI refreshes both cart and current preview. Preview failures show their reason and leave no preview card.
- **Preview facts:** only a successful `preview_order` result from the current turn may supply a preview or order total; other tool outputs omit totals.
- **Conversation state:** chat history comes from the client; cart and pending preview always come from the DB.
- **Context:** send only recent messages and cap tool results to a few items; keep the prompt short for Groq's free-tier token limit.
- **Model:** Groq model id comes from `GROQ_MODEL`; show a friendly message when the provider rate-limits a request.

---

## 7. Evals

```
npm run eval -- --limit 40     # minimum 25
```

For each intent:

1. Mint a fresh user through `POST /api/eval/token`.
2. Send the turns to `/api/chat`, adding a scripted "yes" only if the expected outcome is an order.
3. Read final state from the API (cart, orders).
4. Score with `oracle.ts`, which reads the CSVs and **does not import guardrail code**, so one bug cannot hide itself.

| Metric | Definition |
|---|---|
| Task success | final state matches the expected outcome |
| Constraint violations | allergen, diet, budget, closed restaurant, order without consent (target 0) |
| Avg tool calls | counted from the stream |
| Latency | p50 and p95 per intent, excluding scripted waits |
| Cost | tokens × list price, plus actual spend |

`adapter.ts` maps the `intents.json` format to these assertions. Save raw traces and record the model id and commit hash. Put the numbers in the README, including failures.

---

## 8. Deployment and Environment

| Piece | Host | Note |
|---|---|---|
| Backend + MCP | Render free web service | Sleeps after 15 idle minutes and takes about a minute to wake; 750 free hours per workspace per month |
| Frontend + agent | Vercel Hobby | set the backend URL |
| Database | Supabase free | Pauses after low activity over 7 days; use the **session pooler** (port 5432, IPv4) |

### `.env.example`

```bash
# backend
NODE_ENV=production
PORT=3000
DATABASE_URL=postgresql://postgres.PROJECT_REF:PASSWORD@POOLER_HOST:5432/postgres
JWT_SECRET=              # openssl rand -hex 32
JWT_EXPIRES_IN=60d
CORS_ORIGIN=https://your-app.vercel.app
CONFIRMATION_TTL_SECONDS=300
RECONFIRM_THRESHOLD=2000
SIM_SPEED=30

# frontend (server-side only, never NEXT_PUBLIC_ for keys)
NEXT_PUBLIC_API_URL=https://your-api.onrender.com
LLM_PROVIDER=google      # google | groq | openrouter
LLM_MODEL=
GOOGLE_GENERATIVE_AI_API_KEY=
GROQ_API_KEY=
OPENROUTER_API_KEY=

# evals
EVAL_API_URL=https://your-api.onrender.com
EVAL_CHAT_URL=https://your-app.vercel.app/api/chat
LLM_INPUT_USD_PER_MTOK=
LLM_OUTPUT_USD_PER_MTOK=
```

### Staying live until Jan 31, 2027

- Point UptimeRobot or cron-job.org at `GET /health` every 10 minutes. It keeps Render awake and generates database activity.
- Run only this one free service in the Render workspace, so the monthly hours last.
- Add email alerts and check both dashboards weekly.
- If reliability matters more than cost, move Render to the paid instance for the judging window.

### Connecting a real client

```json
{ "mcpServers": { "twiggy": {
  "url": "https://your-api.onrender.com/mcp",
  "headers": { "Authorization": "Bearer YOUR_TOKEN" }
}}}
```

This is the Cursor form. For Claude Desktop, bridge with `npx mcp-remote <url> --header "Authorization: Bearer <token>"`. Test with MCP Inspector first.

---

## 9. Trade-offs

| Decision | Why | What we give up |
|---|---|---|
| One service layer for REST and MCP | guardrails cannot drift | adapters must stay thin |
| Guardrails in TypeScript, not the prompt | deterministic and testable | more code, less flexible wording |
| Confirmation id stored in Postgres | single-use, atomic, survives restarts | a DB round trip; a signed token alone could be replayed |
| LLM never gets `place_order` in Genie | model cannot order without consent | Genie uses 7 tools through the model, 1 through code |
| Stateless MCP | simple and safe | no server-initiated messages |
| MCP SDK v1 (`@modelcontextprotocol/sdk`) | chosen stack, familiar API | v2 is the newer line; transport and tool registration are isolated in `mcp/` for migration |
| Hide descriptions from tools | removes the main injection channel | weaker semantic search |
| Time-derived order status | no worker, no drift | no real event stream; live push would poll |
| One restaurant per cart | realistic ETA and lifecycle | multi-restaurant requests need two orders |
| `pg` with SQL, no ORM | explicit locks and transactions | hand-written types |
| Free hosting | zero cost | cold starts and pause risk |

### Walkthrough answers

- **Why does the confirmation id live in code?** A prompt is a request; a transaction is a rule. The id binds user, cart version, total and expiry, and works once.
- **How does the agent decide to ask or act?** See section 6. Unsafe actions are blocked in code whichever it chooses.
- **One eval failure and what changed?** Keep a log during the build: intent, trace, root cause, fix, before and after. Use a real one.

---

## 10. Build Order

1. Schema, seed, data checks.
2. Guardrails and confirmation flow with tests (including two concurrent `place_order` calls).
3. REST, then `/api/eval/token` and MCP; verify in Inspector.
4. **Deploy now**, before the UI.
5. Genie, then evals, then fixes.
6. Optional: live tracking, "your usual", then one bonus (Hinglish is likely the cheapest).
