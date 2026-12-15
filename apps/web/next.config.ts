import type { NextConfig } from "next";

// Hosted demo (docs/DEPLOY.md): Vercel builds without NEXT_PUBLIC_API_URL use the demo API on Render.
// Set NEXT_PUBLIC_API_URL in Vercel to point elsewhere; local builds keep http://localhost:4000.
const DEMO_API = "https://edu-platform-api-gbcg.onrender.com";
const apiUrl = process.env.NEXT_PUBLIC_API_URL || (process.env.VERCEL ? DEMO_API : undefined);

// DEF-04: demo sign-in shortcuts only in a dedicated demo build. Explicit NEXT_PUBLIC_DEMO_MODE wins; otherwise local
// and Vercel preview builds (which talk to the synthetic demo API) show them and Vercel production never does.
const demoMode = process.env.NEXT_PUBLIC_DEMO_MODE ?? (process.env.VERCEL_ENV === "production" ? "false" : "true");

// DEF-18: security headers. The session token lives in localStorage (bearer API on another origin), so the main
// protection is limiting what an injected script could do: connect-src and img-src allow only this site and the API,
// which blocks sending a stolen token elsewhere; framing, plugins and foreign form targets are refused.
// 'unsafe-inline' for scripts is still needed by Next.js without a nonce middleware (documented residual risk).
const apiOrigin = (() => { try { return apiUrl ? new URL(apiUrl).origin : "http://localhost:4000"; } catch { return ""; } })();
const dev = process.env.NODE_ENV !== "production";
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: ${apiOrigin}`,
  "font-src 'self' data:",
  `connect-src 'self' ${apiOrigin}${dev ? " ws: http://localhost:*" : ""}`,
  `frame-src 'self' ${apiOrigin}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join("; ");
const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Permissions-Policy", value: "camera=(self), geolocation=(self), microphone=()" },
];

const nextConfig: NextConfig = {
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  // The shared package ships TypeScript source (API contract, schemas, i18n).
  transpilePackages: ["@edu/shared"],
  env: {
    NEXT_PUBLIC_DEMO_MODE: demoMode,
    ...(apiUrl ? { NEXT_PUBLIC_API_URL: apiUrl } : {}),
    // Shown on /version beside the API's own revision, to confirm web and API run the same release (docs/STAGING.md).
    NEXT_PUBLIC_WEB_RELEASE: "v2.1",
    NEXT_PUBLIC_BUILD_SHA: process.env.VERCEL_GIT_COMMIT_SHA || process.env.GIT_COMMIT || "local",
    NEXT_PUBLIC_BUILD_BRANCH: process.env.VERCEL_GIT_COMMIT_REF || process.env.GIT_BRANCH || "",
  },
};

export default nextConfig;
