import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import { errorText, type ApiErrorBody, type Locale } from '@edu/shared';

/** API base URL from app.json "extra.apiUrl". On a phone use the computer's LAN address, not localhost. */
export const API_URL: string = (Constants.expoConfig?.extra as { apiUrl?: string } | undefined)?.apiUrl ?? 'http://localhost:4000';

/** Interface language for error texts (DEF-11): set by App when the user switches language. */
let uiLocale: Locale = 'sq';
export const setUiLocale = (l: Locale) => { uiLocale = l; };

export class ApiRequestError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

let token: string | null = null;
let orgId: string | null = null;

export const session = {
  async load() {
    token = await SecureStore.getItemAsync('edu.token');
    orgId = await SecureStore.getItemAsync('edu.org');
    return { token, orgId };
  },
  async setToken(v: string | null) {
    token = v;
    if (v) await SecureStore.setItemAsync('edu.token', v);
    else await SecureStore.deleteItemAsync('edu.token');
  },
  async setOrg(v: string | null) {
    orgId = v;
    if (v) await SecureStore.setItemAsync('edu.org', v);
    else await SecureStore.deleteItemAsync('edu.org');
  },
};

export async function api<T>(path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  if (orgId) headers['x-org-id'] = orgId;
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { method: body !== undefined ? 'POST' : 'GET', headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  } catch {
    // Offline or server unreachable: shown as a pending/offline state by the screens.
    throw new ApiRequestError(0, 'offline', errorText(uiLocale, 'network', 0));
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const err = (data as ApiErrorBody | null)?.error;
    const code = err?.code ?? 'http_error';
    throw new ApiRequestError(res.status, code, errorText(uiLocale, code, res.status, err?.message ?? String(res.status)));
  }
  return data as T;
}

export const newKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
