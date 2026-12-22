# Twiggy Genie frontend

The Next.js app talks to the Express API through a same-origin route proxy. The proxy stores the backend JWT in an HttpOnly cookie and forwards it only to the backend; the browser does not read or store the token.

1. Start the backend from `backend/` with `npm run dev`.
2. In `frontend/`, copy `.env.example` to `.env.local` if the backend is not at `http://localhost:3000`, then set `BACKEND_API_URL` to the backend origin.
3. Run `npm run dev` from `frontend/` and open the URL printed by Next.js.

The UI covers account creation and sign-in, profile preferences, restaurant/menu search, cart updates, order preview and confirmation, order history, and deterministic chat. All eligibility, totals, ownership, and order confirmation checks remain enforced by the backend.
