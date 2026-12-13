/**
 * Certificate PDF (requirement 39): landscape A4 with the school's colour, the holder's name, the text,
 * dates, serial, printed signatory names and a QR code that opens the public verification page.
 */
import QRCode from 'qrcode';
import { encode, pdfFromPages, width } from './pdf';

export interface CertificatePdf {
  school: string; title: string; holder: string; body: string; serial: string;
  issuedOn: string; expiresOn: string | null; verifyUrl: string; color: string;
  signatories: { name: string; role: string }[];
  labels: { serial: string; issued: string; expires: string; verify: string; signed: string };
  watermark?: string;
}

const W = 842, H = 595;
const rgb = (hex: string) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  const n = m ? parseInt(m[1]!, 16) : 0x1e3a8a;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => (v / 255).toFixed(3)).join(' ');
};
const center = (text: string, size: number, y: number, bold = false) =>
  `BT /${bold ? 'F2' : 'F1'} ${size} Tf ${((W - width(text, size, bold)) / 2).toFixed(1)} ${y.toFixed(1)} Td (${encode(text)}) Tj ET`;

function wrap(text: string, size: number, max: number): string[] {
  const out: string[] = [];
  for (const para of text.split(/\n+/)) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (width(next, size, false) > max && line) { out.push(line); line = word; } else line = next;
    }
    if (line) out.push(line);
  }
  return out;
}

export function renderCertificatePdf(c: CertificatePdf): Buffer {
  const color = rgb(c.color);
  const ops: string[] = [
    `${color} RG 6 w 24 24 ${W - 48} ${H - 48} re S`,
    `${color} RG 1 w 36 36 ${W - 72} ${H - 72} re S`,
    `${color} rg`, center(c.school.toUpperCase(), 14, H - 90, true), '0 0 0 rg',
    `${color} rg`, center(c.title, 30, H - 145, true), '0 0 0 rg',
    center(c.holder, 26, H - 215, true),
  ];
  let y = H - 255;
  for (const line of wrap(c.body, 12, W - 260).slice(0, 7)) { ops.push(center(line, 12, y)); y -= 18; }
  const dates = `${c.labels.issued}: ${c.issuedOn}${c.expiresOn ? `   ·   ${c.labels.expires}: ${c.expiresOn}` : ''}`;
  ops.push(center(dates, 11, 165));
  // Signatories: printed names over a line.
  const n = c.signatories.length;
  c.signatories.slice(0, 3).forEach((s, i) => {
    const cx = 90 + ((W - 360) / Math.max(n, 1)) * (i + 0.5);
    ops.push(`0.4 w ${(cx - 85).toFixed(1)} 118 m ${(cx + 85).toFixed(1)} 118 l S`);
    ops.push(`BT /F2 10 Tf ${(cx - width(s.name, 10, true) / 2).toFixed(1)} 124 Td (${encode(s.name)}) Tj ET`);
    ops.push(`BT /F1 9 Tf ${(cx - width(s.role, 9, false) / 2).toFixed(1)} 104 Td (${encode(s.role)}) Tj ET`);
  });
  ops.push(`BT /F1 7 Tf 90 84 Td (${encode(c.labels.signed)}) Tj ET`);
  // QR code bottom right, with the serial under it.
  const qr = QRCode.create(c.verifyUrl, { errorCorrectionLevel: 'M' });
  const size = qr.modules.size;
  const box = 96, cell = box / size, x0 = W - 70 - box, y0 = 84;
  ops.push('0 0 0 rg');
  for (let r = 0; r < size; r++) for (let col = 0; col < size; col++) {
    if (qr.modules.get(r, col)) ops.push(`${(x0 + col * cell).toFixed(2)} ${(y0 + box - (r + 1) * cell).toFixed(2)} ${cell.toFixed(2)} ${cell.toFixed(2)} re f`);
  }
  ops.push(`BT /F1 8 Tf ${x0.toFixed(1)} 72 Td (${encode(`${c.labels.serial}: ${c.serial}`)}) Tj ET`);
  ops.push(`BT /F1 7 Tf ${x0.toFixed(1)} 62 Td (${encode(c.labels.verify)}) Tj ET`);
  if (c.watermark) ops.push(`0.85 0.1 0.1 rg BT /F2 60 Tf 0.866 0.5 -0.5 0.866 220 160 Tm (${encode(c.watermark)}) Tj ET 0 0 0 rg`);
  return pdfFromPages([ops.join('\n')], W, H);
}
