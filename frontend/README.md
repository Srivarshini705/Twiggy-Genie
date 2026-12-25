# Twiggy Genie frontend

The Next.js app talks to the Express API through a same-origin route proxy. The proxy stores the backend JWT in an HttpOnly cookie and forwards it only to the backend; the browser does not read or store the token. `/api/chat` runs the Groq-backed AI SDK agent and calls the backend MCP endpoint for restaurant, menu, cart, and preview data.

1. Start the backend from `backend/` with `npm run dev` (port 3000 by default).
2. In `frontend/`, copy `.env.example` to `.env.local`, configure `BACKEND_API_URL` and `GROQ_API_KEY`.
3. Run `npm run dev` from `frontend/` (port 3001) and open the URL printed by Next.js.

The UI covers account creation and sign-in, profile preferences, restaurant/menu search, cart updates, order preview and confirmation, order history, and streamed agent chat. The model cannot place an order. All eligibility, totals, ownership, and order confirmation checks remain enforced by the backend.
