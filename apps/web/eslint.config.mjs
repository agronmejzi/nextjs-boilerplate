// DEF-09: non-interactive lint for the web app (`pnpm lint`), also run in CI.
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { FlatCompat } from "@eslint/eslintrc";

const compat = new FlatCompat({ baseDirectory: dirname(fileURLToPath(import.meta.url)) });

// Errors fail the run; the 33 warnings found on the first run (img elements, hook dependencies, unused names in
// existing pages) are reported but not auto-fixed, since changing hook dependencies can change behaviour.
const config = [
  { ignores: [".next/**", "node_modules/**", "next-env.d.ts", "out/**"] },
  ...compat.extends("next/core-web-vitals", "next/typescript"),
];
export default config;
