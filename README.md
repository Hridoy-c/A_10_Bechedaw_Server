# Bechedaw.com API (`api/`)

Express 5 REST API for Bechedaw.com built with strict TypeScript (ESM), MongoDB Native Driver, Stripe, Cloudinary, Gemini, and Better Auth JWT verification (`jose`).

## Tech Stack

- **Runtime & Framework:** Node.js (`>=20.19.0`), Express 5, TypeScript 5.9 (strict, ESM)
- **Database:** MongoDB Native Driver (`mongodb`)
- **Authentication:** Better Auth JWT verification via JWKS (`jose`) + database-backed role/ban/seller checks
- **Payments:** Stripe Checkout Sessions & raw-body verified webhooks (`stripe`)
- **Media:** Cloudinary (`cloudinary`) for listing images and private signed seller verification documents
- **AI Assistant:** Server-only Gemini integration (returns `503` when `GEMINI_API_KEY` is unset)

## Directory Structure

```text
api/src/
  app.ts            Express app, CORS allowlist, security headers, health/ready probes, raw Stripe webhook
  server.ts         Long-running HTTP server entry (http://localhost:5000 by default)
  index.ts          Serverless entry point (Vercel)
  config/
    db.ts           Lazy MongoDB client, DB proxy, safe connect/ping, index setup
    env.ts          Required & optional environment variable validation
  lib/              Shared helpers, Cloudinary/Stripe/image utilities, seller visibility
  middleware/       requireAuth, requireSeller, requireAdmin, rate-limit
  modules/          ai, auth, category, contact, home, listing, notification, order, overview,
                    payment, review, seller, transaction, user, wishlist
  routes/           API router composition (/api and /api/admin)
```

## Environment Variables

Copy `.env.example` (or create `.env`) locally. Never commit `.env` files or secrets.

### Required (`api/src/config/env.ts`)
- `MONGODB_URI` — MongoDB connection string
- `AUTH_URL` — Better Auth base URL (used for JWKS/issuer/audience verification)
- `CLIENT_URL` — Allowed frontend origin(s) for CORS and Stripe redirects
- `STRIPE_SECRET_KEY` — Stripe secret key
- `STRIPE_WEBHOOK_SECRET` — Stripe webhook signing secret for `/api/payments/webhook`
- `CLOUDINARY_CLOUD_NAME` — Cloudinary cloud name
- `CLOUDINARY_API_KEY` — Cloudinary API key
- `CLOUDINARY_API_SECRET` — Cloudinary API secret

### Optional
- `PORT` — Server port (default `5000`)
- `NODE_ENV` — `development` | `production`
- `TRUST_PROXY` — Proxy hop count when deployed behind a reverse proxy
- `GEMINI_API_KEY` — Enables the AI assistant endpoints
- `GEMINI_MODEL` — Gemini model override
- `STRIPE_CURRENCY` — Currency code (default `bdt`)

## API Endpoints

- **Probes:** `GET /api/health`, `GET /api/ready`
- **Public:** `/api/public/home`, `/api/public/listings`, `/api/categories`, `/api/public/contact`, `/api/reviews/listing/:listingId`
- **Authenticated User:** `/api/users`, `/api/wishlist`, `/api/orders`, `/api/payments`, `/api/reviews`, `/api/notifications`, `/api/ai`
- **Seller:** `/api/seller`, `/api/listings`, `/api/orders/sales`, `/api/overview`
- **Admin (`/api/admin/*`):** `users`, `sellers`, `categories`, `listings`, `orders`, `reviews`, `transactions`, `overview`

> **Note:** `POST /api/payments/webhook` is mounted in `src/app.ts` before `express.json()` so Stripe receives the untouched raw request body for signature verification.

## Scripts

```powershell
cd api
npm install
npm run dev         # Start development server with tsx watch
npm test            # Run unit and module tests
npm run typecheck   # Run TypeScript check (tsc --noEmit)
npm run compile     # Compile to dist/ (tsc -p tsconfig.build.json)
npm start           # Run compiled server (node dist/server.js)
```
