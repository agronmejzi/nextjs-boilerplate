/**
 * Minimal text PDF writer for statements and reports. Uses the standard
 * Helvetica fonts with WinAnsi encoding, which covers Albanian (ë, ç, Ë, Ç)
 * and the euro sign, so no font files or third-party packages are needed.
 */

export interface PdfLine {
  text: string;
  bold?: boolean;
  size?: number;
  /** Extra space before the line, in points. */
  gap?: number;
  /** Right-aligned columns: [text, x position of the right edge]. */
  cols?: Array<[string, number]>;
}

const PAGE_W = 595; // A4 in points
const PAGE_H = 842;
const MARGIN = 50;

// WinAnsi code points that differ from Latin-1.
const WIN_ANSI: Record<string, number> = { '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '–': 0x96, '—': 0x97 };

export function encode(text: string): string {
  let out = '';
  for (const ch of text) {
    let code = WIN_ANSI[ch] ?? ch.codePointAt(0)!;
    if (code > 0xff) code = 0x3f; // '?'
    const c = String.fromCharCode(code);
    if (c === '(' || c === ')' || c === '\\') out += '\\' + c;
    else if (code < 0x20 || code > 0x7e) out += '\\' + code.toString(8).padStart(3, '0');
    else out += c;
  }
  return out;
}

/** Approximate Helvetica width (points per 1pt font size) for right alignment. */
export function width(text: string, size: number, bold: boolean): number {
  let w = 0;
  for (const ch of text) {
    if ('il.,:;|!\'’'.includes(ch)) w += 0.25;
    else if ('ftjrI() -'.includes(ch)) w += 0.33;
    else if ('mwMW'.includes(ch)) w += 0.85;
    else if (/[A-Z]/.test(ch)) w += 0.68;
    else w += 0.556;
  }
  return w * size * (bold ? 1.05 : 1);
}

export function renderPdf(lines: PdfLine[], footer?: string): Buffer {
  const pages: string[] = [];
  let ops: string[] = [];
  let y = PAGE_H - MARGIN;
  const flush = () => {
    if (footer) ops.push(`BT /F1 8 Tf ${MARGIN} 30 Td (${encode(`${footer} · ${pages.length + 1}`)}) Tj ET`);
    pages.push(ops.join('\n'));
    ops = [];
    y = PAGE_H - MARGIN;
  };
  for (const l of lines) {
    const size = l.size ?? 10;
    const step = size * 1.45 + (l.gap ?? 0);
    if (y - step < MARGIN) flush();
    y -= step;
    const font = l.bold ? 'F2' : 'F1';
    if (l.text) ops.push(`BT /${font} ${size} Tf ${MARGIN} ${y.toFixed(1)} Td (${encode(l.text)}) Tj ET`);
    for (const [text, right] of l.cols ?? []) {
      const x = right - width(text, size, !!l.bold);
      ops.push(`BT /${font} ${size} Tf ${x.toFixed(1)} ${y.toFixed(1)} Td (${encode(text)}) Tj ET`);
    }
  }
  flush();
  return pdfFromPages(pages, PAGE_W, PAGE_H);
}

/** Writes pages of raw content operators (fonts F1 = Helvetica, F2 = Helvetica-Bold) into a PDF. */
export function pdfFromPages(pages: string[], PAGE_W: number, PAGE_H: number): Buffer {
  const objects: string[] = [];
  const add = (body: string) => { objects.push(body); return objects.length; };
  const catalog = add(''); // placeholder, filled below
  const pagesObj = add('');
  const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const kids: number[] = [];
  for (const content of pages) {
    const stream = Buffer.from(content, 'latin1');
    const c = add(`<< /Length ${stream.length} >>\nstream\n${content}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${c} 0 R >>`));
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objects[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;

  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
