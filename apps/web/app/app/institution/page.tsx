"use client";

import { useEffect, useState } from "react";
import { BILLING_MODELS, GUARDIANSHIP, PERIOD_MODELS, TERM_KEYS, effectiveTemplate, type EffectiveTemplate, type InstitutionTemplate, type MessageKey, type TemplateSettingsT, type TermKey } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, ErrorBox, Field, Input, Loading, PageTitle, Select } from "@/components/ui";
import { ModuleList } from "@/components/billing";

type Current = EffectiveTemplate & { settings: TemplateSettingsT };

export default function InstitutionPage() {
  const { t, can, locale, refresh } = useSession();
  const allowed = can("organization.configure");
  const list = useApi<InstitutionTemplate[]>(allowed ? "/v1/templates" : null);
  const cur = useApi<Current>(allowed ? "/v1/organization/template" : null);
  const [code, setCode] = useState<string | null>(null);
  const [settings, setSettings] = useState<TemplateSettingsT>({ terms: {} });
  const [applyGrading, setApplyGrading] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (cur.data && code === null) { setCode(cur.data.code); setSettings(cur.data.settings); } }, [cur.data, code]);
  if (!allowed) return <ErrorBox message="403" />;
  if ((list.loading && !list.data) || (cur.loading && !cur.data)) return <Loading />;
  if (list.error || cur.error) return <ErrorBox message={(list.error ?? cur.error)!} onRetry={() => { list.reload(); cur.reload(); }} />;
  if (!list.data || !cur.data || !code) return null;
  const lang = locale === "sq" ? "sq" : "en";
  const eff = effectiveTemplate(code, settings);
  const pick = (c: string) => { setCode(c); setSettings({ terms: {} }); setMsg(null); };
  const setTerm = (k: TermKey, v: string) => {
    const mine = { ...(settings.terms?.[lang] ?? {}) } as Record<string, string>;
    if (v) mine[k] = v; else delete mine[k];
    setSettings({ ...settings, terms: { ...settings.terms, [lang]: mine } });
  };
  const apply = async () => {
    setError(null); setMsg(null);
    try { await api("/v1/organization/template", { method: "PUT", body: { template: code, settings, applyGrading } }); setMsg(t("tpl.applied")); cur.reload(); await refresh(); } catch (e) { setError((e as Error).message); }
  };
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={t("tpl.sub")}>{t("tpl.title")}</PageTitle>
      <p className="text-sm text-slate-600">{t("tpl.previewNote")}</p>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4" role="radiogroup" aria-label={t("tpl.type")}>
        {list.data.map((tp) => (
          <button key={tp.code} type="button" role="radio" aria-checked={code === tp.code} onClick={() => pick(tp.code)}
            className={`rounded-[10px] border p-3 text-left text-sm ${code === tp.code ? "border-blue-700 bg-blue-50" : "border-line bg-white hover:border-slate-400"}`}>
            <div className="font-semibold">{t(`tpl.${tp.code}` as MessageKey)}</div>
            <div className="mt-1 flex flex-wrap gap-1">
              <Badge tone={tp.status === "ready" ? "green" : "slate"}>{t(tp.status === "ready" ? "tpl.ready" : "tpl.preview")}</Badge>
              {cur.data!.code === tp.code && <Badge tone="blue">{t("tpl.current")}</Badge>}
            </div>
            <div className="mt-1 text-xs text-slate-600">{tp.terms[lang].students} · {tp.terms[lang].teachers} · {tp.terms[lang].groups}</div>
          </button>
        ))}
      </div>
      <Card title={t(`tpl.${code}` as MessageKey)}>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="text-sm"><div className="text-slate-600">{t("tpl.grading")}</div>{t(`tpl.grading.${eff.grading}` as MessageKey)}</div>
          <div className="text-sm"><div className="text-slate-600">{t("tpl.plan")}</div>{eff.plan}</div>
          <div className="text-sm"><div className="text-slate-600">{t("tpl.modules")}</div><ModuleList modules={eff.modules} /></div>
          <Field label={t("tpl.period")}><Select value={eff.period} onChange={(e) => setSettings({ ...settings, period: e.target.value as TemplateSettingsT["period"] })}>{PERIOD_MODELS.map((p) => <option key={p} value={p}>{t(`tpl.period.${p}` as MessageKey)}</option>)}</Select></Field>
          <Field label={t("tpl.billing")}><Select value={eff.billing} onChange={(e) => setSettings({ ...settings, billing: e.target.value as TemplateSettingsT["billing"] })}>{BILLING_MODELS.map((p) => <option key={p} value={p}>{t(`tpl.billing.${p}` as MessageKey)}</option>)}</Select></Field>
          <Field label={t("tpl.guardianship")}><Select value={eff.guardianship} onChange={(e) => setSettings({ ...settings, guardianship: e.target.value as TemplateSettingsT["guardianship"] })}>{GUARDIANSHIP.map((p) => <option key={p} value={p}>{t(`tpl.guardianship.${p}` as MessageKey)}</option>)}</Select></Field>
        </div>
        <h3 className="mt-4 mb-1 font-semibold">{t("tpl.terms")}</h3>
        <p className="mb-2 text-xs text-slate-600">{t("tpl.overrideHint")}</p>
        <div className="grid gap-3 sm:grid-cols-4">
          {TERM_KEYS.map((k) => (
            <Field key={k} label={t(`tpl.term.${k}` as MessageKey)}>
              <Input value={(settings.terms?.[lang] as Record<string, string> | undefined)?.[k] ?? ""} placeholder={eff.terms[lang][k]} onChange={(e) => setTerm(k, e.target.value)} />
            </Field>
          ))}
        </div>
        <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={applyGrading} onChange={(e) => setApplyGrading(e.target.checked)} />{t("tpl.applyGrading")}</label>
        {error && <ErrorBox message={error} />}
        {msg && <p role="status" className="mt-2 text-sm text-green-800">{msg}</p>}
        <div className="mt-3"><Button onClick={() => void apply()}>{t("tpl.apply")}</Button></div>
      </Card>
    </div>
  );
}
