// Shared origin allowlist for Express CORS and Better Auth trustedOrigins.
// Never `*` and never a bare `*.vercel.app` — only this project's frontend hosts.

// Canonical production frontend origin. FRONTEND_URL is the source of truth
// (same value payment redirects use); the fallback keeps the known deployment
// working when the env var is absent. Trailing slashes are stripped so the
// value is always a bare origin (scheme://host[:port]).
export const PRODUCTION_ORIGIN = (
  process.env.FRONTEND_URL ?? "https://b-14-assignment-10-client-side.vercel.app"
).replace(/\/+$/, "");

// Local development.
export const LOCAL_ORIGINS: readonly string[] = ["http://localhost:3000"];

// Vercel preview deployments of this project only:
//   https://b-14-assignment-10-client-side-<slug>.vercel.app
// Anchored ^...$ and confined to a single label under vercel.app, so
// https://anything.vercel.app, https://evil.com or a trailing-path variant
// can never match.
export const PREVIEW_ORIGIN_PATTERN =
  /^https:\/\/b-14-assignment-10-client-side-[a-z0-9]+(?:-[a-z0-9]+)*\.vercel\.app$/;

// Glob form understood by Better Auth's trustedOrigins matching (project
// specific: the wildcard only follows this project's preview prefix).
export const PREVIEW_ORIGIN_WILDCARD =
  "https://b-14-assignment-10-client-side-*.vercel.app";

// cors `origin` delegate: only a validated origin is passed back so cors
// reflects it in Access-Control-Allow-Origin. Anything else (including a
// missing Origin) is rejected, so the response carries no CORS grant at all.
export function isAllowedOrigin(origin: string | null | undefined): boolean {
  if (!origin) return false;
  if (origin === PRODUCTION_ORIGIN) return true;
  if (LOCAL_ORIGINS.includes(origin)) return true;
  return PREVIEW_ORIGIN_PATTERN.test(origin);
}

// Better Auth trustedOrigins (origin/CSRF checks stay enabled).
export const TRUSTED_ORIGINS: string[] = [
  PRODUCTION_ORIGIN,
  PREVIEW_ORIGIN_WILDCARD,
  ...LOCAL_ORIGINS,
];
