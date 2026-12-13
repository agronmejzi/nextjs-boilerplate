/**
 * White label (requirement 47): a request on a school's own verified domain is served from /s/~<domain>. The API only
 * answers for domains a school has verified, so an unknown host gets a 404 page, never another school's content.
 */
import { NextResponse, type NextRequest } from "next/server";

// Entries starting with "." match any subdomain (".vercel.app" covers Vercel previews; schools never get such a domain).
const PLATFORM_HOSTS = (process.env.PLATFORM_HOSTS ?? "localhost,127.0.0.1,.vercel.app").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
const isPlatformHost = (host: string) => PLATFORM_HOSTS.some((h) => (h.startsWith(".") ? host.endsWith(h) : host === h));
const PASS = /^\/(_next|s\/|enroll|inquiry|verify|set-password|favicon|api)/;

export function middleware(req: NextRequest) {
  const host = (req.headers.get("host") ?? "").split(":")[0]!.toLowerCase();
  if (!host || isPlatformHost(host) || PASS.test(req.nextUrl.pathname)) return NextResponse.next();
  const url = req.nextUrl.clone();
  url.pathname = `/s/~${host}${req.nextUrl.pathname === "/" ? "" : req.nextUrl.pathname}`;
  return NextResponse.rewrite(url);
}

export const config = { matcher: ["/((?!_next/static|_next/image).*)"] };
