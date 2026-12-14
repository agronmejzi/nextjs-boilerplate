/**
 * Renders a school site page (requirement 47). Used by the public server-rendered route and by the editor preview,
 * so what staff preview is what the public will see. No hooks here: it renders on the server and in the client.
 */
import { formatMoney, pick, type PublicPage } from "@edu/shared";
import { ContactForm } from "./site-contact";

const L = {
  sq: { courses: "Kurset dhe tarifat", staff: "Stafi", news: "Lajme", gallery: "Galeria", contact: "Na kontaktoni", seats: "vende të lira", full: "Plot", starts: "Fillon", enroll: "Regjistrohu", per: "tarifa e kursit", preview: "PARAPAMJE: kjo është drafti, jo faqja publike.", noCourses: "Së shpejti grupe të reja.", days: ["", "E hënë", "E martë", "E mërkurë", "E enjte", "E premte", "E shtunë", "E diel"], lang: "English", phone: "Tel.", email: "Email", address: "Adresa" },
  en: { courses: "Courses and fees", staff: "Staff", news: "News", gallery: "Gallery", contact: "Contact us", seats: "seats left", full: "Full", starts: "Starts", enroll: "Enroll", per: "course fee", preview: "PREVIEW: this is the draft, not the public site.", noCourses: "New groups coming soon.", days: ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"], lang: "Shqip", phone: "Phone", email: "Email", address: "Address" },
};

export function SiteView({ data, locale, assetUrl, hrefFor, langHref }: {
  data: PublicPage; locale: "sq" | "en"; assetUrl: (id: string) => string; hrefFor: (slug: string) => string; langHref: string;
}) {
  const t = L[locale];
  const s = data.settings;
  const tx = (v: { sq: string; en?: string } | undefined) => pick(v, locale);
  const day = (iso: string) => { const [y, m, d] = iso.slice(0, 10).split("-"); return locale === "en" ? `${d}/${m}/${y}` : `${d}.${m}.${y}`; };
  const money = (c: number) => formatMoney(c, "EUR", locale === "en" ? "en-GB" : "de-DE");
  const paragraphs = tx(data.page.body).split(/\n{2,}/).filter(Boolean);
  return (
    <div className="min-h-screen bg-white text-slate-900" style={{ ["--brand" as string]: s.primaryColor, ["--accent" as string]: s.accentColor }}>
      {data.preview && <p role="note" className="bg-amber-100 p-2 text-center text-sm text-amber-900">{t.preview}</p>}
      <header style={{ backgroundColor: s.primaryColor }} className="text-white">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 p-4">
          <a href={hrefFor("home")} className="flex items-center gap-3 font-bold">
            {s.logoAssetId && <img src={assetUrl(s.logoAssetId)} alt="" className="h-10 w-10 rounded bg-white object-contain" />}
            <span className="text-lg">{data.schoolName}</span>
          </a>
          <nav aria-label="Menu" className="flex flex-wrap gap-4 text-sm">
            {data.nav.map((n) => <a key={n.slug} href={hrefFor(n.slug)} aria-current={n.slug === data.page.slug ? "page" : undefined} className="underline-offset-4 hover:underline aria-[current=page]:underline">{tx(n.title)}</a>)}
            <a href={langHref} className="rounded-[10px] border border-white/60 px-2">{t.lang}</a>
          </nav>
        </div>
      </header>
      <main className="mx-auto flex max-w-5xl flex-col gap-10 px-4 py-10">
        <section>
          <h1 className="text-3xl font-bold" style={{ color: s.primaryColor }}>{data.page.slug === "home" && tx(s.tagline) ? tx(s.tagline) : tx(data.page.title)}</h1>
          {paragraphs.map((p, i) => <p key={i} className="mt-4 max-w-3xl whitespace-pre-line text-lg text-slate-700">{p}</p>)}
        </section>
        {data.courses && (
          <section aria-labelledby="courses">
            <h2 id="courses" className="mb-4 text-2xl font-semibold">{t.courses}</h2>
            {!data.courses.length && <p>{t.noCourses}</p>}
            <div className="grid gap-4 sm:grid-cols-2">
              {data.courses.map((c) => (
                <article key={c.programId} className="rounded-lg border border-line p-4">
                  <h3 className="text-lg font-semibold">{c.programName}</h3>
                  <ul className="mt-2 flex flex-col gap-2 text-sm">
                    {c.groups.map((g) => (
                      <li key={g.id} className="border-t border-slate-100 pt-2">
                        <span className="font-medium">{g.name}</span> · {g.campusName}
                        <div>{g.slots.map((x) => `${t.days[x.weekday]} ${x.start}–${x.end}`).join(", ")}</div>
                        <div>{g.startsOn && `${t.starts} ${day(g.startsOn)} · `}<strong>{money(g.feeCents)}</strong> {t.per} · {g.seatsLeft > 0 ? `${g.seatsLeft} ${t.seats}` : t.full}</div>
                      </li>
                    ))}
                  </ul>
                </article>
              ))}
            </div>
            {data.enrollUrl && <a href={data.enrollUrl} className="mt-4 inline-block rounded-md px-5 py-3 font-medium text-white" style={{ backgroundColor: s.accentColor }}>{t.enroll}</a>}
          </section>
        )}
        {data.staff && data.staff.length > 0 && (
          <section aria-labelledby="staff">
            <h2 id="staff" className="mb-4 text-2xl font-semibold">{t.staff}</h2>
            <div className="grid gap-4 sm:grid-cols-3">
              {data.staff.map((p) => (
                <article key={p.teacherId} className="rounded-lg border border-line p-4">
                  {p.photoAssetId && <img src={assetUrl(p.photoAssetId)} alt={p.name} className="mb-2 h-32 w-full rounded object-cover" />}
                  <h3 className="font-semibold">{p.name}</h3>
                  <p className="text-sm" style={{ color: s.primaryColor }}>{tx(p.role)}</p>
                  <p className="mt-1 text-sm text-slate-700">{tx(p.bio)}</p>
                </article>
              ))}
            </div>
          </section>
        )}
        {data.news && data.news.length > 0 && (
          <section aria-labelledby="news">
            <h2 id="news" className="mb-4 text-2xl font-semibold">{t.news}</h2>
            <div className="flex flex-col gap-4">
              {data.news.map((n) => (
                <article key={n.id} className="rounded-lg border border-line p-4">
                  <p className="text-xs text-slate-600">{n.date && day(n.date)}</p>
                  <h3 className="text-lg font-semibold">{tx(n.title)}</h3>
                  {n.imageAssetId && <img src={assetUrl(n.imageAssetId)} alt="" className="my-2 max-h-64 rounded object-cover" />}
                  <p className="whitespace-pre-line text-slate-700">{tx(n.body)}</p>
                </article>
              ))}
            </div>
          </section>
        )}
        {data.gallery && data.gallery.length > 0 && (
          <section aria-labelledby="gallery">
            <h2 id="gallery" className="mb-4 text-2xl font-semibold">{t.gallery}</h2>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {data.gallery.map((g) => <figure key={g.assetId}><img src={assetUrl(g.assetId)} alt={tx(g.caption)} className="aspect-square w-full rounded object-cover" /><figcaption className="mt-1 text-xs text-slate-600">{tx(g.caption)}</figcaption></figure>)}
            </div>
          </section>
        )}
        {data.page.blocks.includes("contact") && (
          <section aria-labelledby="contact">
            <h2 id="contact" className="mb-4 text-2xl font-semibold">{t.contact}</h2>
            <dl className="mb-4 grid gap-2 text-sm sm:grid-cols-3">
              {s.contactPhone && <div><dt className="text-slate-600">{t.phone}</dt><dd>{s.contactPhone}</dd></div>}
              {s.contactEmail && <div><dt className="text-slate-600">{t.email}</dt><dd>{s.contactEmail}</dd></div>}
              {s.address && <div><dt className="text-slate-600">{t.address}</dt><dd>{s.address}</dd></div>}
            </dl>
            {data.inquiryFormKey && !data.preview && <ContactForm formKey={data.inquiryFormKey} programs={data.programs ?? []} locale={locale} color={s.accentColor} />}
          </section>
        )}
      </main>
      <footer className="border-t border-line py-6 text-center text-xs text-slate-500">© {data.schoolName}</footer>
    </div>
  );
}
