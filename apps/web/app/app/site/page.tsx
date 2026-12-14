"use client";

import { useEffect, useState } from "react";
import { SITE_BLOCKS, referencedAssets, type MessageKey, type SiteDoc } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, ErrorBox, Field, Input, Loading, PageTitle, Select, useFormat, DateInput } from "@/components/ui";
import { fileToAsset, useAssetUrls } from "@/components/site-editor-assets";

interface Domain { id: string; domain: string; token: string; status: "pending" | "verified"; verifiedAt: string | null; lastCheckedAt: string | null; lastError: string | null }
interface Editor {
  slug: string; draft: SiteDoc; draftUpdatedAt: string; published: { version: number; at: string; url: string } | null; unpublishedChanges: boolean;
  domains: Domain[]; assets: { id: string; mime: string; size: number; alt: string }[]; teachers: { id: string; name: string }[];
}
type Tr = { sq: string; en: string };
const TABS = ["settings", "pages", "staff", "news", "gallery", "domains"] as const;
const area = "rounded-md border border-slate-300 px-3 py-2 text-sm";

/** Requirement 47: one draft for the whole site; preview uses the public renderer; publish freezes a copy. */
export default function SiteEditorPage() {
  const { t, can } = useSession();
  const f = useFormat();
  const d = useApi<Editor>(can("site.manage") ? "/v1/site" : null);
  const [doc, setDoc] = useState<SiteDoc | null>(null);
  const [tab, setTab] = useState<(typeof TABS)[number]>("settings");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [dirty, setDirty] = useState(false);
  useEffect(() => { if (d.data && !dirty) setDoc(d.data.draft); }, [d.data, dirty]);
  const assetUrl = useAssetUrls([...(d.data?.assets.map((a) => a.id) ?? []), ...(doc ? referencedAssets(doc) : [])]);
  if (!can("site.manage")) return <ErrorBox message="403" />;
  if (!d.data || !doc) return d.error ? <ErrorBox message={d.error} onRetry={d.reload} /> : <Loading />;
  const edit = (next: SiteDoc) => { setDoc(next); setDirty(true); setMsg(null); };
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg(null);
    try { await fn(); setMsg({ ok: true, text: ok }); d.reload(); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };
  const save = () => run(async () => { await api("/v1/site/draft", { method: "PUT", body: doc }); setDirty(false); }, t("site.saved"));
  const upload = async (file: File | undefined, alt = "") => {
    if (!file) return null;
    try { return (await api<{ id: string }>("/v1/site/assets", { body: { ...(await fileToAsset(file)), alt } })).id; }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); return null; }
  };
  const published = d.data.published;
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={t("site.sub")}>{t("site.title")}</PageTitle>
      <Card title={<span className="flex flex-wrap items-center gap-2">{t("site.status")}
        {published ? <Badge tone="green">{t("site.publishedV")} {published.version} · {f.dateTime(published.at)}</Badge> : <Badge>{t("site.notPublished")}</Badge>}
        {(dirty || d.data.unpublishedChanges) && <Badge tone="amber">{t("site.unpublishedChanges")}</Badge>}</span>}>
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={save} disabled={!dirty}>{t("site.saveDraft")}</Button>
          <a className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium" href="/app/site/preview" target="_blank" rel="noreferrer">{t("site.preview")}</a>
          <Button variant="secondary" disabled={dirty} onClick={() => run(() => api("/v1/site/publish", { body: {} }), t("site.publishedOk"))}>{t("site.publish")}</Button>
          {published && <Button variant="ghost" onClick={() => run(() => api("/v1/site/unpublish", { body: {} }), t("site.unpublishedOk"))}>{t("site.unpublish")}</Button>}
          {published && <a className="text-sm text-blue-700 underline" href={`/s/${d.data.slug}`} target="_blank" rel="noreferrer">{t("site.openPublic")} /s/{d.data.slug}</a>}
        </div>
        {dirty && <p className="mt-2 text-xs text-slate-600">{t("site.saveBeforePreview")}</p>}
        {msg && <p role={msg.ok ? "status" : "alert"} className={`mt-2 text-sm ${msg.ok ? "text-green-800" : "text-red-800"}`}>{msg.text}</p>}
      </Card>
      <div className="flex flex-wrap gap-2" role="tablist">
        {TABS.map((k) => <Button key={k} role="tab" aria-selected={tab === k} variant={tab === k ? "primary" : "secondary"} onClick={() => setTab(k)}>{t(`site.tab.${k}` as MessageKey)}</Button>)}
      </div>
      {tab === "settings" && <Settings doc={doc} edit={edit} upload={upload} assetUrl={assetUrl} />}
      {tab === "pages" && <Pages doc={doc} edit={edit} />}
      {tab === "staff" && <Staff doc={doc} edit={edit} teachers={d.data.teachers} upload={upload} assetUrl={assetUrl} />}
      {tab === "news" && <News doc={doc} edit={edit} upload={upload} assetUrl={assetUrl} />}
      {tab === "gallery" && <Gallery doc={doc} edit={edit} upload={upload} assetUrl={assetUrl} />}
      {tab === "domains" && <Domains domains={d.data.domains} onChanged={d.reload} />}
    </div>
  );
}

type EditProps = { doc: SiteDoc; edit: (d: SiteDoc) => void };
type UploadProps = { upload: (f: File | undefined, alt?: string) => Promise<string | null>; assetUrl: (id: string) => string };

function TrField({ label, value, onChange, long, max }: { label: string; value: Tr; onChange: (v: Tr) => void; long?: boolean; max?: number }) {
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {(["sq", "en"] as const).map((l) => (
        <Field key={l} label={`${label} (${l.toUpperCase()})`}>
          {long ? <textarea className={area} rows={5} maxLength={max} value={value[l]} onChange={(e) => onChange({ ...value, [l]: e.target.value })} />
            : <Input maxLength={max} value={value[l]} onChange={(e) => onChange({ ...value, [l]: e.target.value })} />}
        </Field>
      ))}
    </div>
  );
}

function ImagePick({ label, id, onChange, upload, assetUrl }: { label: string; id: string | null; onChange: (id: string | null) => void } & UploadProps) {
  const { t } = useSession();
  return (
    <div className="flex items-end gap-3">
      {id && assetUrl(id) && <img src={assetUrl(id)} alt="" className="h-14 w-14 rounded-[10px] border object-contain" />}
      <Field label={label} hint={t("site.imageHint")}><input type="file" accept="image/png,image/jpeg,image/webp" className="text-sm" onChange={async (e) => { const nid = await upload(e.target.files?.[0]); if (nid) onChange(nid); }} /></Field>
      {id && <Button variant="ghost" onClick={() => onChange(null)}>{t("site.remove")}</Button>}
    </div>
  );
}

function Settings({ doc, edit, upload, assetUrl }: EditProps & UploadProps) {
  const { t } = useSession();
  const s = doc.settings;
  const set = (p: Partial<SiteDoc["settings"]>) => edit({ ...doc, settings: { ...s, ...p } });
  return (
    <Card title={t("site.tab.settings")}>
      <div className="flex flex-col gap-4">
        <ImagePick label={t("site.logo")} id={s.logoAssetId} onChange={(id) => set({ logoAssetId: id })} upload={upload} assetUrl={assetUrl} />
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label={t("site.primaryColor")}><input type="color" value={s.primaryColor} onChange={(e) => set({ primaryColor: e.target.value })} className="h-10 w-20" /></Field>
          <Field label={t("site.accentColor")}><input type="color" value={s.accentColor} onChange={(e) => set({ accentColor: e.target.value })} className="h-10 w-20" /></Field>
          <Field label={t("site.defaultLocale")}><Select value={s.defaultLocale} onChange={(e) => set({ defaultLocale: e.target.value as "sq" | "en" })}><option value="sq">Shqip</option><option value="en">English</option></Select></Field>
        </div>
        <TrField label={t("site.tagline")} value={s.tagline} onChange={(v) => set({ tagline: v })} max={160} />
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label={t("site.contactPhone")}><Input value={s.contactPhone ?? ""} onChange={(e) => set({ contactPhone: e.target.value || undefined })} /></Field>
          <Field label={t("site.contactEmail")}><Input type="email" value={s.contactEmail ?? ""} onChange={(e) => set({ contactEmail: e.target.value || undefined })} /></Field>
          <Field label={t("site.address")}><Input value={s.address ?? ""} onChange={(e) => set({ address: e.target.value || undefined })} /></Field>
        </div>
        <fieldset className="flex flex-col gap-3 rounded-[10px] border border-line p-3">
          <legend className="px-1 text-sm font-medium">SEO</legend>
          <TrField label={t("site.seoTitle")} value={s.seoTitle} onChange={(v) => set({ seoTitle: v })} max={70} />
          <TrField label={t("site.seoDescription")} value={s.seoDescription} onChange={(v) => set({ seoDescription: v })} max={160} />
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={s.allowIndexing} onChange={(e) => set({ allowIndexing: e.target.checked })} />{t("site.allowIndexing")}</label>
        </fieldset>
      </div>
    </Card>
  );
}

function Pages({ doc, edit }: EditProps) {
  const { t } = useSession();
  const [i, setI] = useState(0);
  const page = doc.pages[i] ?? doc.pages[0]!;
  const setPage = (p: Partial<SiteDoc["pages"][number]>) => edit({ ...doc, pages: doc.pages.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  const move = (dir: -1 | 1) => { const j = i + dir; if (j < 1 || j >= doc.pages.length || i === 0) return; const pages = [...doc.pages]; [pages[i], pages[j]] = [pages[j]!, pages[i]!]; edit({ ...doc, pages }); setI(j); };
  return (
    <Card title={t("site.tab.pages")}>
      <div className="grid gap-4 md:grid-cols-[200px_1fr]">
        <div className="flex flex-col gap-1">
          {doc.pages.map((p, j) => <Button key={p.slug + j} variant={j === i ? "primary" : "ghost"} onClick={() => setI(j)}>{p.title.sq || p.slug}</Button>)}
          <Button variant="secondary" onClick={() => { edit({ ...doc, pages: [...doc.pages, { slug: `faqe-${doc.pages.length}`, title: { sq: t("site.newPage"), en: "" }, body: { sq: "", en: "" }, blocks: [], inNav: true, seoTitle: { sq: "", en: "" }, seoDescription: { sq: "", en: "" } }] }); setI(doc.pages.length); }}>{t("site.addPage")}</Button>
        </div>
        <div className="flex flex-col gap-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={t("site.pageSlug")} hint={i === 0 ? t("site.homeFixed") : "a-z, 0-9, -"}><Input value={page.slug} disabled={i === 0} onChange={(e) => setPage({ slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "") })} /></Field>
            <label className="flex items-end gap-2 pb-2 text-sm"><input type="checkbox" checked={page.inNav} onChange={(e) => setPage({ inNav: e.target.checked })} />{t("site.inNav")}</label>
            <div className="flex items-end gap-2">{i > 0 && <><Button variant="ghost" onClick={() => move(-1)} aria-label={t("site.up")}>↑</Button><Button variant="ghost" onClick={() => move(1)} aria-label={t("site.down")}>↓</Button><Button variant="danger" onClick={() => { edit({ ...doc, pages: doc.pages.filter((_, j) => j !== i) }); setI(0); }}>{t("site.remove")}</Button></>}</div>
          </div>
          <TrField label={t("site.pageTitle")} value={page.title} onChange={(v) => setPage({ title: v })} max={80} />
          <TrField label={t("site.pageBody")} value={page.body} onChange={(v) => setPage({ body: v })} long max={20000} />
          <fieldset className="flex flex-wrap gap-4 text-sm">
            <legend className="mb-1 font-medium">{t("site.blocks")}</legend>
            {SITE_BLOCKS.map((b) => <label key={b} className="flex items-center gap-1"><input type="checkbox" checked={page.blocks.includes(b)} onChange={(e) => setPage({ blocks: e.target.checked ? [...page.blocks, b] : page.blocks.filter((x) => x !== b) })} />{t(`site.block.${b}` as MessageKey)}</label>)}
          </fieldset>
          <TrField label={t("site.seoTitle")} value={page.seoTitle} onChange={(v) => setPage({ seoTitle: v })} max={70} />
          <TrField label={t("site.seoDescription")} value={page.seoDescription} onChange={(v) => setPage({ seoDescription: v })} max={160} />
        </div>
      </div>
    </Card>
  );
}

function Staff({ doc, edit, teachers, upload, assetUrl }: EditProps & UploadProps & { teachers: { id: string; name: string }[] }) {
  const { t } = useSession();
  const free = teachers.filter((x) => !doc.staff.some((s) => s.teacherId === x.id));
  const set = (i: number, p: Partial<SiteDoc["staff"][number]>) => edit({ ...doc, staff: doc.staff.map((s, j) => (j === i ? { ...s, ...p } : s)) });
  return (
    <Card title={t("site.tab.staff")}>
      <p className="mb-3 text-sm text-slate-600">{t("site.staffNote")}</p>
      {doc.staff.map((s, i) => (
        <div key={s.teacherId} className="mb-4 flex flex-col gap-2 rounded-[10px] border border-line p-3">
          <div className="flex items-center justify-between"><span className="font-medium">{teachers.find((x) => x.id === s.teacherId)?.name}</span><Button variant="ghost" onClick={() => edit({ ...doc, staff: doc.staff.filter((_, j) => j !== i) })}>{t("site.remove")}</Button></div>
          <TrField label={t("site.staffRole")} value={s.role} onChange={(v) => set(i, { role: v })} max={80} />
          <TrField label={t("site.staffBio")} value={s.bio} onChange={(v) => set(i, { bio: v })} long max={1000} />
          <ImagePick label={t("site.photo")} id={s.photoAssetId} onChange={(id) => set(i, { photoAssetId: id })} upload={upload} assetUrl={assetUrl} />
        </div>
      ))}
      {free.length > 0 && (
        <Field label={t("site.addStaff")}>
          <Select value="" onChange={(e) => e.target.value && edit({ ...doc, staff: [...doc.staff, { teacherId: e.target.value, role: { sq: "", en: "" }, bio: { sq: "", en: "" }, photoAssetId: null }] })}>
            <option value="">—</option>{free.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </Select>
        </Field>
      )}
    </Card>
  );
}

function News({ doc, edit, upload, assetUrl }: EditProps & UploadProps) {
  const { t } = useSession();
  const set = (i: number, p: Partial<SiteDoc["news"][number]>) => edit({ ...doc, news: doc.news.map((n, j) => (j === i ? { ...n, ...p } : n)) });
  return (
    <Card title={t("site.tab.news")} actions={<Button onClick={() => edit({ ...doc, news: [{ id: `n${Date.now()}`, date: new Date().toISOString().slice(0, 10), title: { sq: t("site.newPost"), en: "" }, body: { sq: "", en: "" }, imageAssetId: null }, ...doc.news] })}>{t("site.addPost")}</Button>}>
      <p className="mb-3 text-sm text-slate-600">{t("site.newsNote")}</p>
      {doc.news.map((n, i) => (
        <div key={n.id} className="mb-4 flex flex-col gap-2 rounded-[10px] border border-line p-3">
          <div className="flex items-end justify-between gap-2"><Field label={t("site.postDate")}><DateInput value={n.date} onChange={(e) => set(i, { date: e.target.value })} /></Field><Button variant="ghost" onClick={() => edit({ ...doc, news: doc.news.filter((_, j) => j !== i) })}>{t("site.remove")}</Button></div>
          <TrField label={t("site.pageTitle")} value={n.title} onChange={(v) => set(i, { title: v })} max={120} />
          <TrField label={t("site.pageBody")} value={n.body} onChange={(v) => set(i, { body: v })} long max={5000} />
          <ImagePick label={t("site.image")} id={n.imageAssetId} onChange={(id) => set(i, { imageAssetId: id })} upload={upload} assetUrl={assetUrl} />
        </div>
      ))}
    </Card>
  );
}

function Gallery({ doc, edit, upload, assetUrl }: EditProps & UploadProps) {
  const { t } = useSession();
  return (
    <Card title={t("site.tab.gallery")}>
      <Field label={t("site.addImage")} hint={t("site.imageHint")}><input type="file" accept="image/png,image/jpeg,image/webp" className="text-sm" onChange={async (e) => { const id = await upload(e.target.files?.[0]); if (id && !doc.gallery.some((g) => g.assetId === id)) edit({ ...doc, gallery: [...doc.gallery, { assetId: id, caption: { sq: "", en: "" } }] }); }} /></Field>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        {doc.gallery.map((g, i) => (
          <figure key={g.assetId} className="flex flex-col gap-1 rounded-[10px] border border-line p-2">
            {assetUrl(g.assetId) && <img src={assetUrl(g.assetId)} alt="" className="aspect-square w-full rounded object-cover" />}
            <Input aria-label={t("site.caption")} placeholder={t("site.caption")} value={g.caption.sq} onChange={(e) => edit({ ...doc, gallery: doc.gallery.map((x, j) => (j === i ? { ...x, caption: { ...x.caption, sq: e.target.value } } : x)) })} />
            <Button variant="ghost" onClick={() => edit({ ...doc, gallery: doc.gallery.filter((_, j) => j !== i) })}>{t("site.remove")}</Button>
          </figure>
        ))}
      </div>
    </Card>
  );
}

function Domains({ domains, onChanged }: { domains: Domain[]; onChanged: () => void }) {
  const { t } = useSession();
  const f = useFormat();
  const [domain, setDomain] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const act = async (fn: () => Promise<unknown>) => { setMsg(null); try { await fn(); onChanged(); } catch (e) { setMsg((e as Error).message); } };
  return (
    <Card title={t("site.tab.domains")}>
      <p className="mb-3 text-sm text-slate-600">{t("site.domainsNote")}</p>
      <div className="flex flex-wrap items-end gap-2">
        <Field label={t("site.domain")}><Input value={domain} placeholder="www.shkolla.com" onChange={(e) => setDomain(e.target.value)} /></Field>
        <Button onClick={() => act(async () => { await api("/v1/site/domains", { body: { domain } }); setDomain(""); })}>{t("site.addDomain")}</Button>
      </div>
      {msg && <ErrorBox message={msg} />}
      <ul className="mt-4 flex flex-col gap-3">
        {domains.map((d) => (
          <li key={d.id} className="rounded-[10px] border border-line p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{d.domain}</span><Badge tone={d.status === "verified" ? "green" : "amber"}>{t(`site.domain.${d.status}` as MessageKey)}</Badge>
              {d.lastError && <span className="text-red-800">{t("site.lastCheck")} {d.lastCheckedAt && f.dateTime(d.lastCheckedAt)}: {d.lastError}</span>}</div>
            {d.status === "pending" && (
              <div className="mt-2 flex flex-col gap-1">
                <p>{t("site.txtInstruction")}</p>
                <code className="rounded bg-slate-100 p-2">_edu-verify.{d.domain} TXT &quot;{d.token}&quot;</code>
                <div className="flex gap-2"><Button onClick={() => act(() => api(`/v1/site/domains/${d.id}/verify`, { body: {} }))}>{t("site.checkDns")}</Button></div>
              </div>
            )}
            {d.status === "verified" && <p className="mt-1 text-slate-700">{t("site.cnameInstruction")}</p>}
            <Button variant="ghost" onClick={() => act(() => api(`/v1/site/domains/${d.id}`, { method: "DELETE" }))}>{t("site.remove")}</Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}
