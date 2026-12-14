import type { NextConfig } from "next";

// Hosted demo (docs/DEPLOY.md): Vercel builds without NEXT_PUBLIC_API_URL use the demo API on Render.
// Set NEXT_PUBLIC_API_URL in Vercel to point elsewhere; local builds keep http://localhost:4000.
const DEMO_API = "https://edu-platform-api-gbcg.onrender.com";
const apiUrl = process.env.NEXT_PUBLIC_API_URL || (process.env.VERCEL ? DEMO_API : undefined);

const nextConfig: NextConfig = {
  // The shared package ships TypeScript source (API contract, schemas, i18n).
  transpilePackages: ["@edu/shared"],
  ...(apiUrl ? { env: { NEXT_PUBLIC_API_URL: apiUrl } } : {}),
};

export default nextConfig;
