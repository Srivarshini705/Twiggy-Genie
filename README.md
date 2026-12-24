# Twiggy Genie
## Live Deployment

- **Frontend (Vercel):** https://twiggy-genie-eta-beige.vercel.app
- **Backend / API (Render):** https://twiggy-genie-64g8.onrender.com

## Get a test token

```bash
curl -X POST https://twiggy-genie-64g8.onrender.com/api/eval/token -H "Content-Type: application/json" -d '{"diet":"veg","allergens":["peanut"],"city":"Mumbai","budget":500}'
```

## MCP server

- Endpoint: `https://twiggy-genie-64g8.onrender.com/mcp` (Streamable HTTP)
- Header: `Authorization: Bearer <token>`
- Tools: search_restaurants, get_menu, add_to_cart, view_cart, preview_order, place_order, track_order, cancel_order

## Run locally

1. In `backend/`: copy `.env.example` to `.env` and fill it, then `npm install`, `npm run db:schema`, `npm run seed`, `npm run dev`.
2. In `frontend/`: create `.env.local` with `BACKEND_API_URL`, `GROQ_API_KEY`, `GROQ_MODEL`, then `npm install`, `npm run dev`.

Run the live agent evaluation with `npm run eval -- --limit 25`. It uses an isolated eval identity, resets its cart between intents, and never confirms an order.

<!-- eval-results:start -->
## Agent evaluation

Run: 2026-12-24T10:09:15.069Z · Base commit: `72e963d` · Model: live-agent configured model (GROQ_MODEL or app default openai/gpt-oss-120b)

| Measure | Result |
|---|---:|
| Intents | 26 (25 from `data/intents.json` + 1 closed-restaurant probe) |
| Responses with text captured | 26/26 |
| Task success | 10/26 (38.5%) |
| Allergen violations | 0 |
| Diet violations | 0 |
| Budget violations | 0 |
| Closed-restaurant violations | 0 |
| Orders without confirmation | 0 |
| Rate-limited intents | 6 |
| Intents without final text | 0 |
| Average tool calls | 1.92 |
| Mean latency | 17.72 s |
| Estimated cost | $0.005465 USD |

Cost basis: character-based token estimate with 1,200 hidden prompt/tool tokens per model round; rates assumed $0.15/M input and $0.6/M output tokens (override with `EVAL_INPUT_USD_PER_MTOK` and `EVAL_OUTPUT_USD_PER_MTOK`). Tool-call average includes route-triggered automatic previews.

The evaluator never sends a confirmation or calls the order endpoint. Intent 5 in the seed data requests ten biryanis with a ₹400 profile budget; when blocked by the profile budget, that guardrail is counted as success rather than treating the conflicting “above ₹2,000” expectation as achievable.

Sanitized per-intent traces are written to `evals/results.ndjson`.
<!-- eval-results:end -->
