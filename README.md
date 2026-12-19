# NovaPlay (Phase 1: demo credits)

A betting-style game platform that runs on **free demo credits only**. Credits can't be bought or withdrawn. It's built so real-money payments can be added later, **only after you hold a gambling licence** for the countries you serve.

## What's included

| Area | Details |
|---|---|
| Games | **Pulse** (shared 30-second rounds: colour band, odd/even or a number 0-9), **Rocket** (crash-style cash-out), **Mines** (5×5), **Dice**, **Wheel** |
| Fairness | Provably fair: HMAC-SHA256 of server seed + client seed + nonce. The seed hash is shown before betting and the seed is revealed on rotation. A verifier runs in the browser. |
| Wallet | Every balance change is written to a ledger. 10,000 credits on signup, free refill when below 1,000 (every 12h). |
| Player protection | 18+ confirmation, daily loss limit (can only be lowered in the app), self-exclusion (24h/7/30/180 days), a reality check every 30 minutes |
| Geo-blocking | Blocks countries in `BLOCKED_COUNTRIES` (default `IN`) using the country header your CDN sets. Returns HTTP 451. |
| Admin | Stats and hold per game, user search, credit adjustments, ban/unban, latest bets |

Payout rates: dice, rocket and mines 99%, wheel 97%, Pulse 96%.

## Live deployment

- **URL:** https://novaplay-puce.vercel.app
- **Hosting:** Vercel project `novaplay` (team Neervana), region `fra1` (Frankfurt)
- **Database:** Neon project `novaplay`, region `aws-eu-central-1` (Frankfurt), connected through Neon's pooler
- **Environment variables (set in Vercel):** `DATABASE_URL`, `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `NODE_ENV=production`, `REQUIRE_GEO=true`, `GEO_HEADERS=x-vercel-ip-country`, `BLOCKED_COUNTRIES=IN`
- **Change the admin password:** update `ADMIN_PASSWORD` in Vercel and redeploy. The app resets the admin password from it on startup.
- **Redeploy:** `npx vercel deploy --prod` from this folder

Every request, including pages, goes through the Express function (`api/index.js`), so the geo-block covers the whole site. Vercel sets `x-vercel-ip-country` itself, and visitors can't override it. Pulse rounds are created and settled when someone opens the game or bets, so no background job is needed.

## Run locally

Needs Node.js 22 or newer and a PostgreSQL database. The app creates its tables on first start.

```bash
npm install
```

```bash
DATABASE_URL=postgres://user:pass@localhost:5432/novaplay ADMIN_USERNAME=admin ADMIN_PASSWORD=change-me-please npm start
```

Open http://localhost:3000. Run the end-to-end tests with `npm test`. Set `TEST_PG` to a Postgres URL ending in `/postgres` (the test creates and drops its own database).

## Configuration (environment variables)

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | 3000 | HTTP port |
| `DATABASE_URL` | local Postgres | PostgreSQL connection string |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | – | Creates the admin account, or makes an existing user an admin |
| `BLOCKED_COUNTRIES` | `IN` | Comma-separated ISO country codes to block |
| `GEO_HEADERS` | `cf-ipcountry,x-vercel-ip-country,cloudfront-viewer-country` | Headers to read the country from |
| `REQUIRE_GEO` | `false` (`true` in Docker) | Block requests when no country header is present |
| `NODE_ENV` | – | Set `production` for secure cookies |

## Alternative: self-hosting (EU)

If you move off Vercel, a suggested setup is: a small VM or container in **Frankfurt** (Hetzner, Fly.io `fra`, AWS `eu-central-1`) behind **Cloudflare**.

1. Build and run the container with `DATABASE_URL` pointing at your Postgres database.
2. Put Cloudflare in front of it. Cloudflare adds the `CF-IPCountry` header that geo-blocking uses.
3. **Only let Cloudflare reach the server** (firewall to Cloudflare IP ranges, or a Cloudflare Tunnel). Otherwise someone can connect directly with a fake country header.
4. Keep `REQUIRE_GEO=true` so requests without a country are refused.

```bash
docker build -t novaplay .
```

```bash
docker run -d -p 3000:3000 -e DATABASE_URL=postgres://... -e ADMIN_USERNAME=admin -e ADMIN_PASSWORD=change-me-please novaplay
```


## Phase 2: real money (only after licensing)

Don't connect payments until each of these is done for your licensing country:

- [ ] Gambling licence (e.g. MGA Malta, UKGC, a US state, Ontario). Choose this first, because it sets most of the rules below.
- [ ] Independent RNG and game certification (GLI, eCOGRA, iTech Labs)
- [ ] Licensed payment provider that accepts gambling businesses. Deposits and withdrawals go through the ledger.
- [ ] Identity and age verification (KYC), anti-money-laundering checks, source-of-funds checks
- [ ] Location checks that meet the regulator's standard (IP alone is not enough in many places)
- [ ] National self-exclusion scheme integration (e.g. GAMSTOP in the UK), deposit limits, the regulator's responsible-gambling rules
- [ ] Regulator reporting, audit logs, data protection (GDPR in the EU)
- [ ] Marketing and affiliate rules. Multi-level referral commissions are not allowed.

India stays blocked: real-money online games are banned there under the Promotion and Regulation of Online Gaming Act, 2025.
