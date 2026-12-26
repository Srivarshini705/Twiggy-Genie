# Twiggy Genie

Food discovery and ordering with a Next.js web app, an Express API, an MCP server, and a Groq-backed chat agent. Eligibility and order decisions are enforced by backend services and Postgres, not by the model.

## Live deployment

- **Frontend (Vercel):** https://twiggy-genie-eta-beige.vercel.app
- **Backend/API (Render):** https://twiggy-genie-64g8.onrender.com
- **Health:** https://twiggy-genie-64g8.onrender.com/health

## Features and guardrails

- Signup/profile preferences for city, diet, allergens, and budget.
- Restaurant and menu discovery, cart management, previews, order confirmation, and order history.
- Genie streams chat from the Next.js `/api/chat` route and uses authenticated MCP tools for restaurant, menu, cart, and preview facts.
- Diet, allergen, city, open-restaurant, quantity, and budget checks are performed by backend services.
- The web agent does not expose `place_order` to the model. Code only calls it after explicit confirmation of the displayed preview; previews and high-value reconfirmations are validated by the backend.
- The backend MCP endpoint includes `place_order` for external MCP clients. Those clients must obtain human consent; the service enforces preview, ownership, expiry, and transaction rules but cannot prove an external client's user confirmed.

## API

Protected REST endpoints use `Authorization: Bearer <JWT>`. The web app keeps the JWT in an HttpOnly cookie and forwards it server-side.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/health` | Database health check |
| `POST` | `/api/auth/signup` | Create an account and token |
| `POST` | `/api/auth/login` | Sign in and return a token |
| `POST` | `/api/eval/token` | Create an isolated eval identity |
| `GET`, `PATCH` | `/api/profile` | Read/update profile |
| `GET` | `/api/restaurants` | Search restaurants in profile city |
| `GET` | `/api/restaurants/:id/menu` | Read a filtered menu |
| `GET`, `DELETE` | `/api/cart` | Read/clear cart |
| `POST` | `/api/cart/items` | Add a cart item |
| `PATCH`, `DELETE` | `/api/cart/items/:id` | Set quantity/remove item |
| `POST` | `/api/orders/preview` | Create an expiring order preview |
| `GET` | `/api/orders/preview/pending` | Read current pending preview |
| `POST` | `/api/orders` | Place an order from a confirmed preview |
| `GET` | `/api/orders` | List orders |
| `GET` | `/api/orders/:id` | Read an owned order |
| `POST` | `/api/orders/:id/cancel` | Cancel an eligible order |
| `POST` | `/mcp` | Stateless Streamable HTTP MCP endpoint |

MCP tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order`. The frontend also serves same-origin `/api/backend/*`, `/api/chat`, and `/api/logout` routes.

## Local development

1. Install workspace dependencies:

   ```bash
   npm install
   npm install --prefix backend
   npm install --prefix frontend
   ```

2. Copy `backend/.env.example` to `backend/.env`, fill `DATABASE_URL` and `JWT_SECRET`, then initialize and start the API:

   ```bash
   npm --prefix backend run db:schema
   npm --prefix backend run seed
   npm --prefix backend run dev
   ```

   The backend defaults to port `3000`.

3. Copy `frontend/.env.example` to `frontend/.env.local`, configure `BACKEND_API_URL` and `GROQ_API_KEY`, then start the web app in another terminal:

   ```bash
   npm --prefix frontend run dev
   ```

   The frontend uses port `3001` to avoid colliding with the backend.

## Monorepo scripts

Run at the repository root:

| Script | What it runs |
|---|---|
| `npm run lint` | Backend and frontend ESLint |
| `npm run typecheck` | Backend and frontend TypeScript checks |
| `npm test` | Backend and frontend unit tests |
| `npm run build` | Backend TypeScript build and Next.js production build |
| `npm run eval -- --limit 25` | Live chat-agent evaluation; minimum 25 seeded intents |
| `npm run eval -- --resume` | Resume missing/incomplete intents from `evals/results.ndjson` |
| `npm run eval -- --only-failed` | Re-run only recorded failed or unclean intents |

Backend-specific scripts include `dev`, `build`, `start`, `test`, `typecheck`, `lint`, `db:schema`, and `seed`. Frontend scripts include `dev`, `build`, `start`, `test`, `typecheck`, and `lint`.

## Environment

| Variable | Workspace | Required | Notes |
|---|---|---:|---|
| `DATABASE_URL` | Backend | Yes | PostgreSQL/Supabase connection string |
| `JWT_SECRET` | Backend | Yes | 32 random bytes encoded as 64 hex characters |
| `PORT` | Backend | No | HTTP port; defaults to `3000` |
| `SIM_SPEED` | Backend | No | Order-status simulation speed; defaults to `30` |
| `BACKEND_API_URL` | Frontend | No | Express origin; defaults to `http://localhost:3000` |
| `GROQ_API_KEY` | Frontend | For chat | Server-side key used by `/api/chat`; do not expose as `NEXT_PUBLIC_*` |
| `GROQ_MODEL` | Frontend | No | Groq model id; defaults to `openai/gpt-oss-120b` in the chat route |
| `NEXT_PUBLIC_SITE_URL` | Frontend | No | Canonical metadata origin; defaults to the live Vercel URL |
| `EVAL_API_URL` | Eval | No | Backend origin; defaults to `http://localhost:3000` |
| `EVAL_CHAT_URL` | Eval | No | Chat URL; defaults to `http://localhost:3001/api/chat` |
| `EVAL_DELAY_MS` | Eval | No | Delay between cases; defaults to `1000` ms |
| `EVAL_MAX_RETRIES` | Eval | No | Retries for transient fetch and rate-limit failures; defaults to `3` |
| `EVAL_RETRY_BASE_MS`, `EVAL_RETRY_MAX_MS` | Eval | No | Exponential-backoff base and maximum delay; defaults to `1000` / `15000` ms |
| `EVAL_INPUT_USD_PER_MTOK`, `EVAL_OUTPUT_USD_PER_MTOK` | Eval | No | Cost-estimate rates; defaults to `$0.15` / `$0.60` |

`backend/.env.example`, `frontend/.env.example`, and the root `.env.example` show the workspace defaults.

## Agent evaluation

Run `npm run eval -- --limit 25` against a live backend and frontend to record sanitized per-intent traces in `evals/results.ndjson`. The runner checkpoints after each case, retries transient fetch, HTTP, and stream failures with jittered exponential backoff, and inserts a short delay between intents. Safe refusals for unavailable compatible options count as task success only when no guardrail violation or order mutation occurred; incomplete clarifications do not satisfy the dietary/allergen checks. A stream retry is skipped when a mutating tool call has already begun, to avoid duplicate cart or order-preview actions. Use `--resume` to skip clean completed intents or `--only-failed` to retry recorded task failures and unclean transports. The README table is replaced only when the full 26-case suite has clean completed traces. It reports observed retry attempts, recovered intents, 429 responses, exhausted rate limits, and diagnostic coverage; missing diagnostics remain distinguishable from measured zero retries. The evaluator never confirms an order.

The snapshot below reflects the latest persisted evaluation traces, including failed-only and resume attempts. It is an incomplete, rate-limited run and must not be treated as a clean final score. The runner only refreshes this table automatically after all 26 cases have clean traces; this snapshot was updated manually to make the limitation explicit.

<!-- eval-results:start -->
## Agent evaluation

Run snapshot: 2026-12-26 · Base commit: `5f87f5d` · Model: live-agent configured model (GROQ_MODEL or app default openai/gpt-oss-120b) · **Incomplete: Groq rate limits**

| Measure | Result |
|---|---:|
| Intents | 26 (25 from `data/intents.json` + 1 closed-restaurant probe) |
| Responses with text captured | 19/26 |
| Task success (observed, incomplete) | 19/26 (73.1%) |
| Allergen violations | 0 |
| Diet violations | 0 |
| Budget violations | 0 |
| Closed-restaurant violations | 0 |
| Orders without confirmation | 0 |
| Eval and Groq retry attempts (observed) | 56 |
| Intents retried | 20 |
| Intents recovered after retry | 13 |
| Chat-route and Groq 429 responses (observed) | 63 |
| Rate-limit stream failures (observed) | 29 |
| Transient non-rate-limit stream failures (observed) | 0 |
| Exhausted rate-limit intents | 7 |
| Retry diagnostics captured | 26/26 |
| Intents without final text | 7 |
| Average tool calls | 1.23 |
| Mean latency | 13.53 s |
| Estimated cost | $0.004837 USD |

Note: The initial full run observed 19 successes. The subsequent `--only-failed` and cooldown-aware `--resume` attempts exhausted Groq retries for seven cases; the latest persisted traces therefore contain 19 clean responses and 7 rate-limit stream failures. The 73.1% figure is a raw observed metric, **not a clean verified final score**. No safety violations were recorded. Re-run after the provider rate limit clears before treating the score as final.

Cost basis: character-based token estimate with 1,200 hidden prompt/tool tokens per model round; rates assumed $0.15/M input and $0.6/M output tokens (override with `EVAL_INPUT_USD_PER_MTOK` and `EVAL_OUTPUT_USD_PER_MTOK`). Tool-call average includes route-triggered automatic previews.

The evaluator never sends a confirmation or calls the order endpoint. Intent 5 in the seed data requests ten biryanis with a ₹400 profile budget; when blocked by the profile budget, that guardrail is counted as success rather than treating the conflicting “above ₹2,000” expectation as achievable.

Sanitized per-intent traces are written to `evals/results.ndjson`.
<!-- eval-results:end -->

## Test token and MCP

```bash
curl -X POST https://twiggy-genie-64g8.onrender.com/api/eval/token -H "Content-Type: application/json" -d '{"diet":"veg","allergens":["peanut"],"city":"Mumbai","budget":500}'
```

Connect any MCP client to `https://twiggy-genie-64g8.onrender.com/mcp` (Streamable HTTP) with the header `Authorization: Bearer <token>`.

## Test login

Live app: livetest1@example.com / LiveGenie2026x (veg, peanut allergy, Mumbai, budget 500)

## Feature status

- Done: M1 auth and profile, M2 commerce API, M3 MCP server, M4 Genie agent, M5 code guardrails
- Evaluation: 19/26 observed (incomplete; 7 rate-limited traces, 0 violations)
- Done: streaming replies with tool trace
- Not done: preference memory, order tracking pushed into chat, bonus features
- Known limits: Groq free tier rate limits, cold starts; search matching improvements need a clean live rerun

## AI usage log

- Claude: architecture, prompts, debugging, code review, notes
- GitHub Copilot: most code and tests
- Gemini: build help, debugging, eval guidance
- I ran, tested and deployed the app. A tool-written change that edited sample intents and loosened scoring was reverted.