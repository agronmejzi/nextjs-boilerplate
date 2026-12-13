"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { can, translate, type Locale, type Me, type MessageKey, type Permission, type Role } from "@edu/shared";
import { api, storage } from "./api";

interface SessionValue {
  me: Me | null;
  loading: boolean;
  orgId: string | null;
  roles: Role[];
  locale: Locale;
  setLocale: (l: Locale) => void;
  setOrg: (id: string) => void;
  t: (k: MessageKey) => string;
  can: (p: Permission) => boolean;
  /** Optional module switched on by the school's subscription (requirement 49). */
  hasModule: (m: string) => boolean;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
}

const Ctx = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [orgId, setOrgId] = useState<string | null>(null);
  const [locale, setLocaleState] = useState<Locale>("sq");

  useEffect(() => {
    const saved = localStorage.getItem("edu.locale") as Locale | null;
    if (saved) setLocaleState(saved);
  }, []);

  const refresh = useCallback(async () => {
    if (!storage.token) { setMe(null); setLoading(false); return; }
    try {
      const m = await api<Me>("/v1/me");
      setMe(m);
      const chosen = m.memberships.find((x) => x.orgId === storage.orgId) ?? m.memberships[0];
      if (chosen) { storage.orgId = chosen.orgId; setOrgId(chosen.orgId); }
    } catch {
      setMe(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const roles = useMemo(() => me?.memberships.find((m) => m.orgId === orgId)?.roles ?? [], [me, orgId]);
  const labels = useMemo(() => {
    const l = me?.memberships.find((m) => m.orgId === orgId)?.labels;
    return (locale === "sq" ? l?.sq : l?.en) ?? {};
  }, [me, orgId, locale]);
  const modules = useMemo(() => me?.memberships.find((m) => m.orgId === orgId)?.modules ?? [], [me, orgId]);

  const value: SessionValue = {
    me, loading, orgId, roles, locale,
    setLocale: (l) => { localStorage.setItem("edu.locale", l); setLocaleState(l); document.documentElement.lang = l; },
    setOrg: (id) => { storage.orgId = id; setOrgId(id); },
    // The school's vocabulary from its institution template (requirement 50) wins over the default label.
    t: (k) => labels[k] ?? translate(locale, k),
    can: (p) => can(roles, p),
    hasModule: (m) => modules.includes(m),
    refresh,
    logout: async () => {
      await api("/v1/auth/logout", { body: {} }).catch(() => undefined);
      storage.token = null; storage.orgId = null; setMe(null);
      window.location.href = "/login";
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSession outside SessionProvider");
  return v;
}

/** Load data with explicit loading, error and retry states. */
export function useApi<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!path);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    let alive = true;
    setLoading(true);
    setError(null);
    api<T>(path)
      .then((d) => { if (alive) setData(d); })
      .catch((e: Error) => { if (alive) setError(e.message); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [path, tick]);
  return { data, error, loading, reload: () => setTick((x) => x + 1) };
}
