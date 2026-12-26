# Twiggy Genie Architecture

Twiggy Genie is a Next.js web application, a TypeScript/Express API with an MCP server, and a Supabase/PostgreSQL database. The LLM proposes actions; backend services validate eligibility, totals, ownership, and order transitions.

## Runtime shape

```mermaid
flowchart LR
  Browser --> Next["Next.js App Router<br/>Vercel"]
  Next --> Proxy["/api/backend/*<br/>HttpOnly session cookie"]
  Next --> Chat["/api/chat<br/>AI SDK + Groq"]
  Proxy --> API["Express REST + MCP<br/>Render"]
  Chat -->|MCP tools + JWT| API
  MCPClient["External MCP client"] -->|Bearer token| API
  API --> Services["Commerce services + guardrails"]
  Services --> DB[("Supabase PostgreSQL")]
```

- The browser does not receive or store the backend JWT. Signup/login are proxied through Next.js, which stores the token in an HttpOnly, SameSite=Lax cookie. The backend proxy forwards it as a bearer token.
- The chat route validates the session, opens an authenticated MCP client, exposes only read/cart/preview tools to the model, and streams the model/tool trace to the UI.
- The backend exposes REST routes and stateless Streamable HTTP MCP at `/mcp`; both delegate commerce operations to the same services.
- Database ownership is derived from the verified JWT. Browser or model input cannot set a user id or authoritative prices/totals.

## Workspace map

```text
backend/
  src/app.ts                 Express middleware, health, routes, 404 and JSON errors
  src/server.ts              HTTP server and shutdown
  src/routes/                auth, eval token, profile, restaurants, cart, orders, MCP
  src/services/              restaurant/menu, cart, ETA, order and preview operations
  src/guardrails/dish.ts     diet and allergen rules
  src/mcp/server.ts          MCP tool schemas and handlers
  src/db/                    PostgreSQL pool, schema, seed and import helpers
  tests/                     Vitest + Supertest tests
frontend/
  app/                       App Router page, metadata, error/loading/404, API routes
  app/api/backend/           Same-origin REST proxy and JWT cookie handling
  app/api/chat/              Groq-backed streamed agent and confirmation gate
  components/GenieApp.tsx    Account, discovery, cart, orders, profile, chat UI
  lib/                       REST client, confirmation, cart context, Groq retry helper
evals/run.mjs                Live eval runner and README result-table writer
data/                        Restaurant, dish and intent fixtures
```

## Backend API

`backend/src/app.ts` installs Helmet, parses JSON up to 1 MiB, checks PostgreSQL in `/health` with a five-second timeout, and ends with a JSON 404 and centralized JSON error middleware. Protected routes use bearer JWTs; signup, login, health, and eval-token creation are public.

| Method | Path | Auth | Behavior |
|---|---|---|---|
| `GET` | `/health` | No | `select 1`; returns `{ "ok": true }` or HTTP 503 with an error |
| `POST` | `/api/auth/signup` | No | Validates credentials/profile, hashes password, returns token |
| `POST` | `/api/auth/login` | No | Checks credentials, returns token |
| `POST` | `/api/eval/token` | No | Mints a new eval profile/token |
| `GET`, `PATCH` | `/api/profile` | Yes | Read/update the authenticated profile |
| `GET` | `/api/restaurants` | Yes | Search open restaurants in profile city |
| `GET` | `/api/restaurants/:id/menu` | Yes | Fetch eligible menu items |
| `GET`, `DELETE` | `/api/cart` | Yes | Read or clear cart |
| `POST` | `/api/cart/items` | Yes | Add/update cart items |
| `PATCH`, `DELETE` | `/api/cart/items/:id` | Yes | Set quantity or remove item |
| `POST` | `/api/orders/preview` | Yes | Create an expiring preview |
| `GET` | `/api/orders/preview/pending` | Yes | Get the current preview |
| `POST` | `/api/orders` | Yes | Place an order from a valid preview |
| `GET` | `/api/orders` | Yes | List own orders |
| `GET` | `/api/orders/:id` | Yes | Get an owned order |
| `POST` | `/api/orders/:id/cancel` | Yes | Cancel an eligible order |
| `POST` | `/mcp` | Yes | Streamable HTTP MCP transport |
| `GET`, `DELETE` | `/mcp` | No | Return HTTP 405 |

Unknown routes return JSON 404. Malformed/oversized JSON requests return JSON 400/413. Unexpected server errors return a generic JSON 500; server-side details are logged.

## MCP and agent

The backend registers `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order`. MCP restaurant search returns only open restaurants with at least one profile-compatible dish; an exact search for a closed restaurant returns `RESTAURANT_CLOSED` rather than an ambiguous empty result. The frontend chat model receives every tool except `place_order`; order placement is invoked by route code only after an explicit whole-message affirmation or the Confirm button, against the pending preview id. A high-value preview requires a second, separate confirmation.

External MCP clients can call `place_order` themselves, so the backend enforces preview identity, expiry, cart version, current profile, budget, restaurant status, and transactional order rules, but cannot independently verify a user's intent in a third-party client.

Groq requests use the AI SDK's custom fetch at the chat route. HTTP 429 and 5xx responses and transient fetch failures are retried up to three times with exponential backoff and jitter; `Retry-After` seconds or HTTP dates are observed subject to a 10-second per-delay bound. Exhausted requests become a user-facing temporary-service error, not an asserted successful action. Sanitized error class/status details are logged, and retry diagnostics are emitted even when stream consumption fails. `maxRetries: 0` prevents hidden duplicate SDK retries.

## Guardrails and order lifecycle

- Diet and allergen filtering live in `backend/src/guardrails/dish.ts` and restaurant/cart services. The same service path powers REST and MCP.
- Restaurant lookup/menu/cart checks use the authenticated profile city and current restaurant-open state.
- Cart quantity is bounded; totals are recomputed from database prices. A cart belongs to one user and one restaurant.
- Preview creation and order placement validate profile budget, cart contents/version, restaurant status, expiry, and current dish eligibility. Order writes use transactions.
- The web model cannot place an order. The backend still requires a valid single-use preview for every order and requires reconfirmation above ₹2,000.
- Chat does not accept model-supplied prices or user identity. Restaurant/dish data is treated as untrusted text.

## Data and environment

`backend/src/db/schema.sql` defines the PostgreSQL schema. `backend/src/db/seed.ts` loads the restaurant/dish fixtures in `data/`. The backend expects:

| Variable | Required | Default/meaning |
|---|---|---|
| `DATABASE_URL` | Yes | PostgreSQL/Supabase URL |
| `JWT_SECRET` | Yes | 32 random bytes, 64 hex characters |
| `PORT` | No | `3000` |
| `SIM_SPEED` | No | `30`, order status simulation speed |
| `GROQ_API_KEY`, `GROQ_MODEL` | No | Accepted by backend config; chat provider configuration belongs in the frontend runtime |

The frontend reads `BACKEND_API_URL` (defaults to `http://localhost:3000`), `GROQ_API_KEY`, `GROQ_MODEL` (defaults to `openai/gpt-oss-120b`), and optional `NEXT_PUBLIC_SITE_URL`. Frontend local dev/start scripts use port 3001. Eval variables include `EVAL_API_URL`, `EVAL_CHAT_URL`, `EVAL_DELAY_MS` (defaults to 1,000 ms), `EVAL_MAX_RETRIES`, `EVAL_RETRY_BASE_MS`, `EVAL_RETRY_MAX_MS`, `EVAL_INPUT_USD_PER_MTOK`, and `EVAL_OUTPUT_USD_PER_MTOK`. See the root and workspace `.env.example` files for examples.

## Commands

Run from the repository root:

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run eval -- --limit 25
```

The root commands run each corresponding backend/frontend script. Backend additionally has `db:schema` and `seed`. The live eval writes sanitized traces to `evals/results.ndjson` after each case, retries transient fetch, HTTP, and stream failures with bounded jittered exponential backoff, and uses a 1-second default delay between intents. It avoids replaying stream failures after mutating tool calls. `npm run eval -- --resume` skips clean completed traces; `npm run eval -- --only-failed` retries recorded task failures and unclean transports. The runner replaces the README `## Agent evaluation` section only when all 26 canonical cases have clean completed traces; a partial run leaves the existing table untouched.

## Trade-offs

- Guardrails live in code, not the prompt: more code, but predictable.
- Confirmation ids are stored in Postgres: single-use and expiring, at the cost of a database round trip.
- Stateless MCP: simple to host, but no server push.
- Restaurant descriptions are hidden from tools: safer against injection, weaker search.
- Free hosting and Groq free tier: zero cost, but cold starts and rate limits.

## Data model

```mermaid
erDiagram
  users ||--o| carts : has
  carts ||--o{ cart_items : contains
  users ||--o{ order_previews : creates
  users ||--o{ orders : places
  order_previews ||--o| orders : confirms
  orders ||--o{ order_items : contains
  restaurants ||--o{ dishes : serves
  dishes ||--o{ cart_items : in
  dishes ||--o{ order_items : in
```