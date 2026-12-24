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

Run: 2026-12-23T15:19:43.264Z · Base commit: `14c1e55` · Model: live-agent configured model (GROQ_MODEL or app default openai/gpt-oss-120b)

| Measure | Result |
|---|---:|
| Intents | 26 (25 from `data/intents.json` + 1 closed-restaurant probe) |
| Task success | 9/26 (34.6%) |
| Responses with text captured | 14/26 |
| Allergen violations | 0 |
| Diet violations | 0 |
| Budget violations | 0 |
| Closed-restaurant violations | 0 |
| Orders without confirmation | 0 |
| Intents with no final text captured | 12/26 |
| Rate-limited intents | Not captured by the initial run |
| Closed-restaurant probe | No agent tools ran; response was incomplete |
| Average tool calls | 1.85 |
| Mean latency | 2.65 s |
| Estimated cost | $0.005292 USD |

Cost basis: character-based token estimate with 1,200 hidden prompt/tool tokens per model round; rates assumed $0.15/M input and $0.6/M output tokens (override with `EVAL_INPUT_USD_PER_MTOK` and `EVAL_OUTPUT_USD_PER_MTOK`). Tool-call average includes route-triggered automatic previews.

The evaluator never sends a confirmation or calls the order endpoint. Intent 5 requests ten biryanis with a ₹400 profile budget, conflicting with its “above ₹2,000” expectation; a budget block is treated as policy success, but this run instead asked for the city. An isolated post-run probe returned the agent’s sanitized provider rate-limit message. The initial run's 12 responses without text cannot be individually attributed to rate limiting because the initial evaluator did not capture stream error frames; `evals/run.mjs` now records those and defaults to a 60-second interval between intents. The closed-restaurant probe did not reach any tool call, so its zero observed violations are not evidence that the guardrail passed.

Sanitized per-intent traces are written to `evals/results.ndjson`.
<!-- eval-results:end -->
