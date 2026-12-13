import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The shared package ships TypeScript source (API contract, schemas, i18n).
  transpilePackages: ["@edu/shared"],
};

export default nextConfig;
