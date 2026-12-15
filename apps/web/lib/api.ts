"use client";

import { errorText, type ApiErrorBody, type Locale } from "@edu/shared";

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

/** DEF-11: the user's language for error texts (same storage key as the session's language switch). */
function uiLocale(): Locale {
  const l = typeof window === "undefined" ? null : localStorage.getItem("edu.locale");
  return l === "en" || l === "de" ? l : "sq";
}

export class ApiRequestError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: unknown) {
    super(message);
  }
}

const TOKEN_KEY = "edu.token";
const ORG_KEY = "edu.org";

export const storage = {
  get token() { return typeof window === "undefined" ? null : localStorage.getItem(TOKEN_KEY); },
  set token(v: string | null) { if (v) localStorage.setItem(TOKEN_KEY, v); else localStorage.removeItem(TOKEN_KEY); },
  get orgId() { return typeof window === "undefined" ? null : localStorage.getItem(ORG_KEY); },
  set orgId(v: string | null) { if (v) localStorage.setItem(ORG_KEY, v); else localStorage.removeItem(ORG_KEY); },
};

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers["content-type"] = "application/json";
  const token = storage.token;
  if (token) headers.authorization = `Bearer ${token}`;
  const org = storage.orgId;
  if (org) headers["x-org-id"] = org;
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
      headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    throw new ApiRequestError(0, "network", errorText(uiLocale(), "network", 0));
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const err = (data as ApiErrorBody | null)?.error;
    if (res.status === 401 && typeof window !== "undefined" && !path.startsWith("/v1/auth")) {
      storage.token = null;
      window.location.href = "/login";
    }
    if (res.status === 403 && err?.code === "mfa_enrollment_required" && typeof window !== "undefined" && !window.location.pathname.startsWith("/app/security")) {
      window.location.href = "/app/security?required=1";
    }
    const code = err?.code ?? "http_error";
    throw new ApiRequestError(res.status, code, errorText(uiLocale(), code, res.status, err?.message ?? res.statusText), err?.details);
  }
  return data as T;
}

/** A fresh idempotency key per user action; retries of the same action reuse it. */
export const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

/** Fetches a protected file (PDF, Excel, CSV) with the session and saves it. */
export async function download(path: string, filename: string): Promise<void> {
  const token = storage.token;
  const org = storage.orgId;
  const res = await fetch(`${API_URL}${path}`, {
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(org ? { "x-org-id": org } : {}) },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null) as ApiErrorBody | null;
    const code = body?.error?.code ?? "http_error";
    throw new ApiRequestError(res.status, code, errorText(uiLocale(), code, res.status, body?.error?.message ?? res.statusText));
  }
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement("a");
  link.href = url; link.download = filename; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Fetches a protected image with the session and returns an object URL (the caller revokes it). */
export async function blobUrl(path: string): Promise<string> {
  const token = storage.token;
  const org = storage.orgId;
  const res = await fetch(`${API_URL}${path}`, { headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(org ? { "x-org-id": org } : {}) } });
  if (!res.ok) throw new ApiRequestError(res.status, "http_error", errorText(uiLocale(), "http_error", res.status, res.statusText));
  return URL.createObjectURL(await res.blob());
}
