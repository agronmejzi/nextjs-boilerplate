"use client";

import { useState, type FormEvent } from "react";
import type { AssistantAnswer, AssistantResult, MessageKey } from "@edu/shared";
import { api, API_URL, storage } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, ErrorBox, Input, Loading, Money, PageTitle, Table, useFormat } from "@/components/ui";

interface Overview { provider: "rules" | "claude"; examples: string[]; history: AssistantAnswer[] }

export default function AssistantPage() {
  const { t } = useSession();
  const overview = useApi<Overview>("/v1/assistant");
  const [question, setQuestion] = useState("");
  const [current, setCurrent] = useState<AssistantAnswer | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e?: FormEvent, q = question) => {
    e?.preventDefault();
    if (q.trim().length < 3) return;
    setBusy(true); setError(null);
    try { setCurrent(await api<AssistantAnswer>("/v1/assistant/questions", { body: { question: q } })); setQuestion(q); overview.reload(); }
    catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };

  return (
    <div>
      <PageTitle sub={t("ast.sub")}>{t("ast.title")}</PageTitle>
      <div className="grid gap-4 lg:grid-cols-[1fr_300px]">
        <div className="flex flex-col gap-4">
          <Card>
            <form onSubmit={submit} className="flex flex-col gap-2 sm:flex-row">
              <label htmlFor="ast-q" className="sr-only">{t("ast.question")}</label>
              <Input id="ast-q" className="flex-1" placeholder={t("ast.question")} value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={500} />
              <Button type="submit" disabled={busy || question.trim().length < 3}>{t("ast.ask")}</Button>
            </form>
            {overview.data && (
              <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
                <span className="text-slate-600">{t("ast.examples")}:</span>
                {overview.data.examples.map((ex) => (
                  <button key={ex} type="button" onClick={() => void submit(undefined, ex)} className="rounded-full border border-slate-300 bg-white px-3 py-1 text-xs hover:bg-slate-50">{ex}</button>
                ))}
              </div>
            )}
          </Card>
          {busy && <Loading />}
          {error && <ErrorBox message={error} />}
          {current && <AnswerView a={current} onError={setError} />}
        </div>
        <Card title={t("ast.history")}>
          {overview.data && (
            <>
              <Badge tone={overview.data.provider === "claude" ? "purple" : "slate"}>{t(`ast.provider.${overview.data.provider}`)}</Badge>
              <ul className="mt-2 flex flex-col gap-1 text-sm">
                {overview.data.history.map((h) => (
                  <li key={h.id}><button type="button" className="text-left text-blue-800 hover:underline" onClick={() => setCurrent(h)}>{h.question}</button></li>
                ))}
              </ul>
            </>
          )}
        </Card>
      </div>
    </div>
  );
}

function AnswerView({ a, onError }: { a: AssistantAnswer; onError: (m: string) => void }) {
  const { t } = useSession();
  return (
    <div className="flex flex-col gap-3">
      <Card title={a.question} actions={<Badge tone={a.provider === "claude" ? "purple" : "slate"}>{t(`ast.provider.${a.provider}`)}</Badge>}>
        <p role="status" className="whitespace-pre-wrap text-base">{a.answer}</p>
      </Card>
      {a.results.map((r, i) => <ResultView key={i} r={r} answerId={a.id} index={i} onError={onError} />)}
    </div>
  );
}

function ResultView({ r, answerId, index, onError }: { r: AssistantResult; answerId: string; index: number; onError: (m: string) => void }) {
  const { t, locale } = useSession();
  const fmt = useFormat();
  const [showSources, setShowSources] = useState(false);
  const sq = locale !== "en";
  const title = t(`ast.tool.${r.tool}` as MessageKey);
  if (r.unavailable) return <Card title={title}><p className="text-sm text-slate-700">{t("ast.noPermission")}</p></Card>;
  // The export needs the signed-in session, so it is fetched and saved as a file here.
  const download = async () => {
    try {
      const res = await fetch(`${API_URL}/v1/assistant/questions/${answerId}/results/${index}/csv`, {
        headers: { authorization: `Bearer ${storage.token}`, ...(storage.orgId ? { "x-org-id": storage.orgId } : {}) },
      });
      if (!res.ok) throw new Error(res.statusText);
      const url = URL.createObjectURL(await res.blob());
      const link = document.createElement("a");
      link.href = url; link.download = `${r.tool}.csv`; link.click();
      URL.revokeObjectURL(url);
    } catch (e) { onError((e as Error).message); }
  };
  const cell = (type: string, v: string | number | null | undefined) => {
    if (v === null || v === undefined || v === "") return "–";
    if (type === "money") return <Money cents={Number(v)} />;
    if (type === "date") return fmt.date(String(v));
    if (type === "month") return fmt.date(`${v}-01`).replace(/^1 /, "");
    if (r.tool === "room_availability" && typeof v === "string" && (v === "free" || v.startsWith("busy: "))) {
      return v === "free" ? <Badge tone="green">{t("ast.free")}</Badge> : <span><Badge tone="amber">{t("ast.busy")}</Badge> {v.slice(6)}</span>;
    }
    return String(v);
  };
  return (
    <Card title={title} actions={r.rows.length > 0 && <Button variant="secondary" onClick={() => void download()}>{t("ast.csv")}</Button>}>
      <dl className="mb-3 grid gap-1 text-sm sm:grid-cols-[120px_1fr]">
        <dt className="font-medium text-slate-700">{r.range.from ? t("ast.period") : t("ast.asOf")}</dt>
        <dd>{r.range.from ? `${fmt.date(r.range.from)} – ${fmt.date(r.range.to)}` : fmt.date(r.range.to)}</dd>
        <dt className="font-medium text-slate-700">{t("ast.method")}</dt>
        <dd className="text-slate-800">{sq ? r.method.sq : r.method.en}</dd>
      </dl>
      {r.rows.length === 0 ? <p className="text-sm text-slate-600">{t("ast.noRows")}</p> : (
        <Table head={r.columns.map((c) => (sq ? c.label.sq : c.label.en))}>
          {r.rows.map((row, i) => (
            <tr key={i}>{r.columns.map((c) => <td key={c.key} className="px-2 py-2 tabular-nums">{cell(c.type, row[c.key])}</td>)}</tr>
          ))}
        </Table>
      )}
      {r.sourceCount > 0 && (
        <div className="mt-3">
          <Button variant="ghost" onClick={() => setShowSources((s) => !s)}>{t("ast.sources").replace("{n}", String(r.sourceCount))}</Button>
          {showSources && (
            <ul className="mt-1 flex flex-wrap gap-1 text-xs">
              {r.sources.map((s) => <li key={s.id}><a href={s.link} className="rounded-[10px] border border-line px-2 py-0.5 text-blue-800 hover:bg-slate-50">{s.label}</a></li>)}
            </ul>
          )}
        </div>
      )}
    </Card>
  );
}
