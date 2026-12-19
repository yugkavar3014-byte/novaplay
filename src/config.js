const list = (v, d) => (v ?? d).split(',').map(s => s.trim()).filter(Boolean);

export const config = {
  port: Number(process.env.PORT) || 3000,
  production: process.env.NODE_ENV === 'production',
  databaseUrl: process.env.DATABASE_URL || 'postgres://postgres@localhost:5432/novaplay',

  // Demo economy: credits are free, can never be bought or withdrawn.
  startingCredits: 10_000,
  refillAmount: 5_000,
  refillBelow: 1_000,
  refillCooldownMs: 12 * 60 * 60 * 1000,
  minStake: 10,
  maxStake: 100_000,

  // Geo-blocking. Country comes from a header your CDN sets (Cloudflare, Vercel, CloudFront).
  blockedCountries: list(process.env.BLOCKED_COUNTRIES, 'IN').map(c => c.toUpperCase()),
  geoHeaders: list(process.env.GEO_HEADERS, 'cf-ipcountry,x-vercel-ip-country,cloudfront-viewer-country').map(h => h.toLowerCase()),
  requireGeo: process.env.REQUIRE_GEO === 'true', // fail closed when no country header is present

  pulseRoundMs: 30_000,
  pulseLockMs: 5_000,
  sessionMs: 30 * 24 * 60 * 60 * 1000,
};
