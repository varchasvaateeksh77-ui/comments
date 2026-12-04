# Comment Arena

Mobile-first Netlify bio-link site with live Supabase Realtime leaderboard and token-gated creator updates.

## 1. Supabase Setup

1. Create a fresh Supabase project.
2. Open **SQL Editor** and run `supabase/migrations/001_leaderboard.sql`.
3. Copy **Project URL**, **anon public key**, and **service_role key** from **Settings -> API**.

## 2. Environment Variables

Copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

Required variables:
- `VITE_SUPABASE_URL` — Public browser Supabase URL
- `VITE_SUPABASE_ANON_KEY` — Public browser Supabase anon key (`SELECT` only via RLS)
- `SUPABASE_URL` — Server-only Supabase URL for Netlify Function
- `SUPABASE_SERVICE_ROLE_KEY` — Server-only key (never prefix with `VITE_`)
- `CREATOR_ADMIN_TOKEN` — Long random secret for HMAC signing and direct API updates (never prefix with `VITE_`)
- `CREATOR_ADMIN_PASSWORD` — Password checked at step 1 of `/arena-gate` before any OTP email is sent
- `CREATOR_ADMIN_EMAIL` — Destination email for 6-digit verification codes
- `RESEND_API_KEY` *(optional)* — Sends 6-digit gate codes directly via Resend; if omitted, uses Supabase Auth `signInWithOtp` (ensure Supabase **Auth -> Email Templates -> Magic Link** includes `{{ .Token }}`)

## 3. Local Run & Checks

```bash
npm install
npm run dev           # Frontend only (Vite)
npx netlify dev       # Frontend + /.netlify/functions/leaderboard-update
npm run typecheck
npm run build
npm test
```

## 4. Hidden Creator Gate

Navigate directly to `/arena-gate` (unlinked from public pages and `noindex,nofollow`).
1. Enter `CREATOR_ADMIN_PASSWORD` to send a 6-digit code to `CREATOR_ADMIN_EMAIL`.
2. Enter the 6-digit code to unlock a 12-hour signed creator session (`sessionStorage`) and award `+1 WIN`, set standings, or delete rows.

Direct API example:

```bash
curl -X POST https://your-site.netlify.app/.netlify/functions/leaderboard-update \
  -H "Authorization: Bearer $CREATOR_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"action":"increment_win","handle":"@Comment_3","episode":1}'
```

## 5. Netlify Deploy

1. Connect repo in Netlify (`netlify.toml` sets `npm run build`, publish `dist`, functions `netlify/functions`).
2. Add all required env vars from `.env.example` in **Site configuration -> Environment variables**.
3. Deploy. Connected bio-link visitors receive Supabase Realtime updates with zero rebuilds.
