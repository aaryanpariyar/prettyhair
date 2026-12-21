// A one-page PDF from positioned text and lines, using the fonts every PDF reader has built in.
// shortcut: built-in fonts only cover Latin text, so Devanagari prints as "?"; embed a Unicode font when invoices go Nepali.

const esc = (t) => String(t).replace(/[^\x20-\x7e\xa0-\xff]/g, '?').replace(/[\\()]/g, '\\$&');
const FONTS = { r: 'Helvetica', b: 'Helvetica-Bold', m: 'Courier' };

// items: { text, x, y, size = 10, font = 'r' | 'b' | 'm', right = false } or { line: [x1, y1, x2, y2] }. A4, points, origin bottom-left.
export function pdf(items) {
  const ops = items.map((it) => {
    if (it.line) return `${it.line[0]} ${it.line[1]} m ${it.line[2]} ${it.line[3]} l S`;
    const size = it.size || 10, text = esc(it.text);
    // Courier is 0.6 em per character, so monospaced text can be right-aligned without font metrics.
    const x = it.right ? it.x - text.replace(/\\(.)/g, '$1').length * 0.6 * size : it.x;
    return `BT /${it.font || 'r'} ${size} Tf ${x.toFixed(2)} ${it.y} Td (${text}) Tj ET`;
  }).join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << ${Object.keys(FONTS).map((k, i) => `/${k} ${4 + i} 0 R`).join(' ')} >> >> /Contents 7 0 R >>`,
    ...Object.values(FONTS).map((f) => `<< /Type /Font /Subtype /Type1 /BaseFont /${f} /Encoding /WinAnsiEncoding >>`),
    `<< /Length ${Buffer.byteLength(ops, 'latin1')} >>\nstream\n${ops}\nendstream`,
  ];
  let out = '%PDF-1.4\n';
  const at = [];
  objs.forEach((o, i) => { at.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const rs = (p) => 'Rs ' + (p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function invoicePdf(inv, lines, client, seller, paid) {
  const it = [];
  const t = (text, x, y, o = {}) => it.push({ text, x, y, ...o });
  t(seller.seller_name, 50, 790, { size: 18, font: 'b' });
  if (seller.seller_address) t(seller.seller_address, 50, 772);
  if (seller.seller_pan) t(`PAN/VAT: ${seller.seller_pan}`, 50, 758);
  t(inv.vat_paisa ? 'TAX INVOICE' : 'INVOICE', 545, 790, { size: 16, font: 'm', right: true });
  t(inv.number, 545, 772, { font: 'm', right: true });
  t(`Issued ${inv.issued_on}`, 545, 758, { font: 'm', right: true });
  t(`Due ${inv.due_on}`, 545, 744, { font: 'm', right: true });
  t('Bill to', 50, 715, { font: 'b' });
  let y = 700;
  for (const l of [client.name, client.owner_name, client.address, client.city, client.pan_vat && `PAN/VAT: ${client.pan_vat}`]) if (l) { t(l, 50, y); y -= 14; }
  if (inv.period_start) t(`Period ${inv.period_start} to ${inv.period_end}`, 545, 715, { font: 'm', right: true });
  y = Math.min(y, 640) - 10;
  t('Description', 50, y, { font: 'b' }); t('Qty', 370, y, { font: 'b' }); t('Unit', 460, y, { font: 'm', right: true }); t('Amount', 545, y, { font: 'm', right: true });
  it.push({ line: [50, y - 6, 545, y - 6] });
  y -= 22;
  for (const l of lines) {
    t(l.description.slice(0, 60), 50, y); t(String(l.qty), 370, y);
    t(rs(l.unit_paisa), 460, y, { font: 'm', right: true }); t(rs(l.amount_paisa), 545, y, { font: 'm', right: true });
    y -= 16;
  }
  it.push({ line: [300, y + 6, 545, y + 6] });
  y -= 8;
  const row = (label, v, o = {}) => { t(label, 300, y, o); t(v, 545, y, { font: 'm', right: true }); y -= 16; };
  row('Subtotal', rs(inv.subtotal_paisa));
  if (inv.discount_paisa) row(`Discount${inv.discount_note ? ` (${inv.discount_note})` : ''}`, '-' + rs(inv.discount_paisa));
  if (inv.vat_paisa) row(`VAT ${inv.vat_bp / 100}%`, rs(inv.vat_paisa));
  row('Total', rs(inv.total_paisa), { font: 'b' });
  if (paid) row('Paid', '-' + rs(paid));
  row(inv.status === 'void' ? 'VOID' : 'Balance due', rs(inv.status === 'void' ? 0 : Math.max(0, inv.total_paisa - paid)), { font: 'b' });
  if (inv.note) t(inv.note.slice(0, 90), 50, y - 20);
  t('Pay by cash, bank transfer, eSewa or Khalti. Quote the invoice number as the reference.', 50, 60, { size: 9 });
  return pdf(it);
}
