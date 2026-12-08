// PDF logic: make a job report fillable, read its fields, and build the final signed PDF.
// Everything runs on the device. Nothing is sent over the network.
import * as pdfjs from "./pdf.min.mjs";

pdfjs.GlobalWorkerOptions.workerSrc = new URL("./pdf.worker.min.mjs", import.meta.url).href;
const STD_FONTS = new URL("./", import.meta.url).href;
const { PDFDocument, rgb, TextAlignment, PDFName, PDFString, PDFBool, StandardFonts,
        PDFTextField, PDFSignature, PDFRef, layoutMultilineText } = window.PDFLib;

export const GRID_ROWS = [
  { key: "Date", label: "Date", pdf: "Date" },
  { key: "DepartureTime", label: "Departure time", pdf: "Departuretime" },
  { key: "ArrivalTime", label: "Arrival time", pdf: "Arrivaltime" },
  { key: "WorkBegins", label: "Work begins", pdf: "Workbegins" },
  { key: "BreakTime", label: "Break time (HR/MIN)", pdf: "Breaktime(HR/MIN)" },
  { key: "WorkEnd", label: "Work end", pdf: "Workend" },
  { key: "Return", label: "Return", pdf: "Return" },
];
const INSET = 1.5;
const GRID_FONT = 9, JP_FONT = 10;

export async function openWithPdfjs(bytes) {
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, standardFontDataUrl: STD_FONTS });
  const doc = await task.promise;
  doc.close = () => task.destroy();
  return doc;
}

// ---------------------------------------------------------------- detection
const norm = (s) => s.replace(/\s+/g, "");
const mul = (m, n) => [m[0]*n[0]+m[2]*n[1], m[1]*n[0]+m[3]*n[1], m[0]*n[2]+m[2]*n[3], m[1]*n[2]+m[3]*n[3], m[0]*n[4]+m[2]*n[5]+m[4], m[1]*n[4]+m[3]*n[5]+m[5]];
const apply = (m, x, y) => [m[0]*x+m[2]*y+m[4], m[1]*x+m[3]*y+m[5]];

async function readStrokes(page) {
  const { OPS } = pdfjs;
  const strokeOps = new Set([OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  const list = await page.getOperatorList();
  let ctm = [1,0,0,1,0,0]; const stack = []; const out = [];
  list.fnArray.forEach((fn, i) => {
    const a = list.argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() || [1,0,0,1,0,0];
    else if (fn === OPS.transform) ctm = mul(ctm, a);
    else if (fn === OPS.constructPath && strokeOps.has(a[0]) && a[2]) {
      const [x0, y0, x1, y1] = a[2];
      const pts = [apply(ctm,x0,y0), apply(ctm,x1,y0), apply(ctm,x0,y1), apply(ctm,x1,y1)];
      const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
      out.push({ x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) });
    }
  });
  const w = (r) => r.x1 - r.x0, h = (r) => r.y1 - r.y0;
  return {
    rects: out.filter(r => w(r) > 3 && h(r) > 3),
    vlines: out.filter(r => w(r) < 1.5 && h(r) > 3).map(r => ({ x: (r.x0 + r.x1) / 2, y0: r.y0, y1: r.y1 })),
  };
}

async function readText(page) {
  const tc = await page.getTextContent();
  return tc.items.filter(t => t.str && t.str.trim()).map(t => ({ s: norm(t.str), raw: t.str, x: t.transform[4], y: t.transform[5] }));
}

const containing = (rects, x, y, minH = 0, maxH = 1e9) =>
  rects.filter(r => r.x0 - 1 <= x && r.x1 + 1 >= x && r.y0 - 1 <= y && r.y1 + 1 >= y && (r.y1 - r.y0) >= minH && (r.y1 - r.y0) <= maxH)
       .sort((a, b) => (a.x1 - a.x0) * (a.y1 - a.y0) - (b.x1 - b.x0) * (b.y1 - b.y0));
const vlinesIn = (vl, x0, x1, bottom, top) =>
  [...new Set(vl.filter(l => l.x > x0 + 2 && l.x < x1 - 2 && l.y0 <= bottom + 2 && l.y1 >= top - 2).map(l => Math.round(l.x * 100) / 100))].sort((a, b) => a - b);

function findFields(text, geo, pno) {
  const { rects, vlines } = geo;
  const fields = [];
  let block = 0;
  const dates = text.filter(t => t.s === "Date" && t.x < 40).sort((a, b) => b.y - a.y);
  for (const d of dates) {
    const rows = [];
    for (const row of GRID_ROWS) {
      const t = text.find(t => t.s === row.pdf && t.x < 40 && t.y <= d.y + 1 && t.y > d.y - 140);
      if (!t) break;
      const r = containing(rects, t.x + 1, t.y + 2, 0, 30)[0];
      if (!r) break;
      rows.push(r);
    }
    if (rows.length !== GRID_ROWS.length) continue;
    const top = rows[0].y1, bottom = rows[rows.length - 1].y0, right = rows[0].x1;
    const xs = [...vlinesIn(vlines, rows[0].x0, right, bottom, top), right];
    if (xs.length < 2) continue;
    block++;
    rows.forEach((row, ri) => {
      for (let c = 0; c < xs.length - 1; c++)
        fields.push({ kind: "grid", name: `P${pno}_Times${block}_${GRID_ROWS[ri].key}_Col${c + 1}`, x0: xs[c], y0: row.y0, x1: xs[c + 1], y1: row.y1 });
    });
  }
  const jp = text.find(t => t.s === "JOBPERFORMED");
  if (jp) {
    const b = containing(rects, jp.x + 1, jp.y + 2, 100, 700)[0];
    if (b) {
      const mid = (b.x0 + b.x1) / 2, top = jp.y - 6;
      fields.push({ kind: "jp", name: `P${pno}_JobPerformed_Left`, x0: b.x0, y0: b.y0, x1: mid, y1: top });
      fields.push({ kind: "jp", name: `P${pno}_JobPerformed_Right`, x0: mid, y0: b.y0, x1: b.x1, y1: top });
      fields.push({ kind: "divider", x0: mid, y0: b.y0, x1: mid, y1: top });
    }
  }
  const se = text.find(t => t.s === "Sinicoengineer");
  if (se) {
    const hdr = containing(rects, se.x + 1, se.y + 2, 0, 30)[0];
    if (hdr) {
      const row = rects.find(r => r !== hdr && Math.abs(r.y1 - hdr.y0) < 1.5 && Math.abs(r.x0 - hdr.x0) < 1.5 && (r.y1 - r.y0) < 60);
      if (row) {
        const split = vlinesIn(vlines, row.x0, row.x1, row.y0, row.y1);
        const mid = split.length ? split[0] : (row.x0 + row.x1) / 2;
        fields.push({ kind: "sig", name: `P${pno}_EngineerSignature`, x0: row.x0, y0: row.y0, x1: mid, y1: row.y1 });
        fields.push({ kind: "sig", name: `P${pno}_CustomerSignature`, x0: mid, y0: row.y0, x1: row.x1, y1: row.y1 });
      }
    }
  }
  return fields;
}

// Find the job number printed in the header (used for the output file name).
function findJobNumber(text) {
  const label = text.find(t => t.s === "JobNumber");
  if (!label) return null;
  const cands = text.filter(t => /^\d{5,}$/.test(t.s) && t.y < label.y && t.y > label.y - 20 && Math.abs(t.x - label.x) < 60);
  return cands.length ? cands[0].s : null;
}

// Quick check whether a PDF is a Sinico job report (as opposed to e.g. a schedule).
export async function looksLikeJobReport(bytes) {
  try {
    const doc = await openWithPdfjs(bytes);
    let hits = 0;
    for (let p = 1; p <= Math.min(doc.numPages, 3); p++) {
      const text = (await readText(await doc.getPage(p))).map(t => t.s).join("|");
      for (const key of ["JOBPERFORMED", "Sinicoengineer", "Departuretime", "JOBREPORT"]) if (text.includes(key)) hits++;
    }
    doc.close();
    return hits >= 2;
  } catch { return false; }
}

const OUR_FIELD = /(Times\d+_\w+_Col\d+|JobPerformed_(Left|Right)|(Engineer|Customer)Signature)$/;

// Returns { bytes, added, jobNumber }. If the PDF already has our fields, it is returned unchanged.
export async function makeFillable(bytes) {
  const doc = await openWithPdfjs(bytes);
  const perPage = [];
  let jobNumber = null;
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const [text, geo] = await Promise.all([readText(page), readStrokes(page)]);
    if (!jobNumber) jobNumber = findJobNumber(text);
    perPage.push(findFields(text, geo, p));
  }
  doc.close();

  const out = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const form = out.getForm();
  if (form.getFields().some(f => OUR_FIELD.test(f.getName()))) return { bytes, added: 0, jobNumber };

  const pages = out.getPages();
  let added = 0;
  perPage.forEach((fields, i) => {
    const page = pages[i];
    for (const f of fields) {
      if (f.kind === "divider") {
        page.drawLine({ start: { x: f.x0, y: f.y0 }, end: { x: f.x1, y: f.y1 }, thickness: 0.5, color: rgb(0.6, 0.6, 0.6) });
        continue;
      }
      const box = { x: f.x0 + INSET, y: f.y0 + INSET, width: f.x1 - f.x0 - 2 * INSET, height: f.y1 - f.y0 - 2 * INSET };
      added++;
      if (f.kind === "sig") {
        const ctx = out.context;
        const widget = ctx.obj({ Type: "Annot", Subtype: "Widget", FT: "Sig", F: 4,
          Rect: [box.x, box.y, box.x + box.width, box.y + box.height], P: page.ref });
        widget.set(PDFName.of("T"), PDFString.of(f.name));
        const ap = ctx.register(ctx.formXObject([], { BBox: [0, 0, box.width, box.height] }));
        widget.set(PDFName.of("AP"), ctx.obj({ N: ap }));
        const ref = ctx.register(widget);
        page.node.addAnnot(ref);
        form.acroForm.addField(ref);
        continue;
      }
      const tf = form.createTextField(f.name);
      tf.addToPage(page, { ...box, borderWidth: 0, backgroundColor: undefined, borderColor: undefined });
      if (f.kind === "grid") { tf.setAlignment(TextAlignment.Center); tf.setFontSize(GRID_FONT); }
      else { tf.enableMultiline(); tf.setAlignment(TextAlignment.Left); tf.setFontSize(JP_FONT); }
      tf.disableScrolling();
    }
  });
  if (!added) return { bytes, added: 0, jobNumber };
  const helv = await out.embedFont(StandardFonts.Helvetica);
  form.updateFieldAppearances(helv);
  form.acroForm.dict.set(PDFName.of("DR"), out.context.obj({ Font: { Helvetica: helv.ref } }));
  form.acroForm.dict.set(PDFName.of("NeedAppearances"), PDFBool.True);
  return { bytes: await out.save({ updateFieldAppearances: false }), added, jobNumber };
}

// ---------------------------------------------------------------- field model
// Groups the fields of a fillable report into what the app shows.
export async function readModel(bytes) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const form = doc.getForm();
  const pages = doc.getPages();
  const annotPage = new Map();
  pages.forEach((p, i) => {
    const annots = p.node.Annots();
    if (annots) for (let k = 0; k < annots.size(); k++) { const r = annots.get(k); annotPage.set(r && r.toString(), i); }
  });
  const widgetPage = (field) => {
    const w = field.acroField.getWidgets()[0];
    if (!w) return 0;
    const ref = doc.context.getObjectRef(w.dict);
    if (ref && annotPage.has(ref.toString())) return annotPage.get(ref.toString());
    return 0;
  };
  const tables = new Map(), jp = new Map(), sigs = [];
  const values = {};
  for (const f of form.getFields()) {
    const name = f.getName();
    const page = widgetPage(f) + 1;
    let m;
    if ((m = name.match(/Times(\d+)_(\w+)_Col(\d+)$/)) && f instanceof PDFTextField) {
      const key = `${page}-${m[1]}`;
      if (!tables.has(key)) tables.set(key, { page, table: +m[1], cols: {} });
      const t = tables.get(key);
      (t.cols[+m[3]] ||= {})[m[2]] = name;
      values[name] = f.getText() || "";
    } else if ((m = name.match(/JobPerformed_(Left|Right)$/)) && f instanceof PDFTextField) {
      if (!jp.has(page)) jp.set(page, { page });
      const r = f.acroField.getWidgets()[0].getRectangle();
      jp.get(page)[m[1].toLowerCase()] = { name, width: r.width, height: r.height };
      values[name] = f.getText() || "";
    } else if ((m = name.match(/(Engineer|Customer)Signature$/))) {
      sigs.push({ name, page, who: m[1].toLowerCase() });
    }
  }
  const tableList = [...tables.values()].sort((a, b) => a.page - b.page || a.table - b.table)
    .map(t => ({ ...t, cols: Object.keys(t.cols).map(Number).sort((a, b) => a - b).map(c => ({ col: c, fields: t.cols[c] })) }));
  return {
    pageCount: pages.length,
    tables: tableList,
    jobPerformed: [...jp.values()].sort((a, b) => a.page - b.page),
    sigs,
    values,
  };
}

// ---------------------------------------------------------------- text fitting
let helvMetrics = null;
async function metricsFont() {
  if (!helvMetrics) {
    const d = await PDFDocument.create();
    helvMetrics = await d.embedFont(StandardFonts.Helvetica);
  }
  return helvMetrics;
}

// Helvetica (WinAnsi) can't print every character; swap or drop the ones it can't.
const SWAPS = { "‘": "'", "’": "'", "“": '"', "”": '"', "–": "-", "—": "-", "…": "...", " ": " ", "\t": "    " };
export async function cleanForPdf(text) {
  const font = await metricsFont();
  let out = "";
  for (const ch of (text || "").normalize("NFC")) {
    const c = SWAPS[ch] ?? ch;
    if (c === "\n" || c === "\r") { out += c; continue; }
    try { font.encodeText(c); font.widthOfTextAtSize(c, 10); out += c; } catch { /* unsupported: dropped */ }
  }
  return out.replace(/\r\n?/g, "\n");
}

// How many printed lines a Job Performed column will use, and how many fit.
export async function measureColumn(text, width, height, fontSize = JP_FONT) {
  const font = await metricsFont();
  const bounds = { x: 1, y: 1, width: width - 2, height: height - 2 };
  const lh = font.heightAtSize(fontSize) * 1.2;
  const capacity = Math.floor(bounds.height / lh);
  const clean = await cleanForPdf(text);
  if (!clean.trim()) return { used: 0, capacity };
  const layout = layoutMultilineText(clean, { alignment: TextAlignment.Left, fontSize, font, bounds });
  return { used: layout.lines.length, capacity };
}

export async function fitsCell(text, width, fontSize = GRID_FONT) {
  const font = await metricsFont();
  return font.widthOfTextAtSize(await cleanForPdf(text), fontSize) <= width - 2;
}

// ---------------------------------------------------------------- output
function dataUrlToBytes(dataUrl) {
  const b64 = dataUrl.split(",")[1];
  const bin = atob(b64); const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8;
}

// Remove a field and its boxes without needing an appearance (pdf-lib's removeField requires one).
function dropField(doc, form, f) {
  for (const w of f.acroField.getWidgets()) {
    const ref = doc.context.getObjectRef(w.dict);
    if (ref) for (const p of doc.getPages()) p.node.removeAnnot(ref);
  }
  form.acroForm.removeField(f.acroField);
}

// Fill values, stamp signatures into every matching box, and flatten so nothing stays editable.
export async function buildPdf(bytes, values, sigs, { signedAt, gridFont = GRID_FONT, jpFont = JP_FONT, attachments = [], photosPerPage = 1,
                                                       extraTables = 0, firstExtraTableNo = 3, jobNumber = "", hoursSummary = null } = {}) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const form = doc.getForm();
  const helv = await doc.embedFont(StandardFonts.Helvetica);
  const images = {};
  for (const who of ["engineer", "customer"]) {
    if (sigs && sigs[who]) images[who] = await doc.embedPng(dataUrlToBytes(sigs[who].png));
  }
  const pages = doc.getPages();
  for (const f of form.getFields()) {
    const name = f.getName();
    const m = name.match(/(Engineer|Customer)Signature$/);
    if (m || f instanceof PDFSignature) {
      const who = m ? m[1].toLowerCase() : null;
      const img = who && images[who];
      if (img) {
        for (const w of f.acroField.getWidgets()) {
          const r = w.getRectangle();
          const page = pages.find(p => { const a = p.node.Annots(); return a && a.asArray().some(x => doc.context.lookup(x) === w.dict); }) || pages[0];
          stampSignature(page, img, r);
        }
      }
      dropField(doc, form, f);
      continue;
    }
    if (f instanceof PDFTextField && name in values) {
      if (/Times\d+_\w+_Col\d+$/.test(name)) f.setFontSize(gridFont);
      else if (/JobPerformed_(Left|Right)$/.test(name)) f.setFontSize(jpFont);
      f.setText(await cleanForPdf(values[name]));
    }
  }
  form.updateFieldAppearances(helv);
  form.flatten({ updateFieldAppearances: false });
  // Tidy up: drop any leftover links to removed boxes, and the now-empty form.
  for (const p of doc.getPages()) {
    const annots = p.node.Annots();
    if (!annots) continue;
    for (let i = annots.size() - 1; i >= 0; i--) {
      const item = annots.get(i);
      const obj = item instanceof PDFRef ? doc.context.lookup(item) : item;
      if (!obj) annots.remove(i);
    }
    if (annots.size() === 0) p.node.delete(PDFName.of("Annots"));
  }
  if (form.getFields().length === 0) doc.catalog.delete(PDFName.of("AcroForm"));
  const boxes = await drawExtraSheets(doc, extraTables, values, { gridFont, firstExtraTableNo, jobNumber });
  boxes.push(...await drawHoursSummary(doc, hoursSummary, { jobNumber }));
  for (const b of boxes) if (images[b.who]) stampSignature(b.page, images[b.who], b.rect);
  await appendAttachments(doc, attachments, photosPerPage);
  if (signedAt) {
    doc.setModificationDate(new Date(signedAt));
    doc.setKeywords([`Signed ${new Date(signedAt).toISOString()}`]);
  }
  doc.setProducer("SinicoUS Service (offline)");
  return await doc.save();
}

function stampSignature(page, img, r) {
  const padX = 4, padY = 0.5;
  const scale = Math.min((r.width - 2 * padX) / img.width, (r.height - 2 * padY) / img.height);
  const w2 = img.width * scale, h2 = img.height * scale;
  page.drawImage(img, { x: r.x + padX, y: r.y + (r.height - h2) / 2, width: w2, height: h2 });
}

// ---------------------------------------------------------------- hours
// Clock times: military "0800" / "800" / "1800", or "08:00", "8", "8am", "2:30 PM". Returns minutes after midnight.
export function parseClock(raw) {
  const s = String(raw || "").trim().toLowerCase().replace(/\s+/g, "").replace(/(hrs?|h)$/, "");
  if (!s) return null;
  let h, m = 0, ap = null;
  let x;
  if ((x = s.match(/^(\d{1,2})(?:[:.](\d{2}))?(am|pm)$/))) { h = +x[1]; m = x[2] ? +x[2] : 0; ap = x[3]; }
  else if ((x = s.match(/^(\d{1,2})[:.](\d{2})$/))) { h = +x[1]; m = +x[2]; }
  else if ((x = s.match(/^(\d{3,4})$/))) { const v = x[1].padStart(4, "0"); h = +v.slice(0, 2); m = +v.slice(2); }
  else if ((x = s.match(/^(\d{1,2})$/))) { h = +x[1]; }
  else return NaN;
  if (ap) { if (h < 1 || h > 12) return NaN; h = (h % 12) + (ap === "pm" ? 12 : 0); }
  if (m > 59 || h > 24 || (h === 24 && m > 0)) return NaN;
  return h * 60 + m;
}

// Break: decimal hours ("0.5" = 30 min, "1.5" = 90 min), or "1:30", or "30min". Returns minutes.
export function parseBreak(raw) {
  const s = String(raw || "").trim().toLowerCase().replace(/\s+/g, "");
  if (!s) return null;
  let x;
  if ((x = s.match(/^(\d+)(?:mins?|m)$/))) return +x[1];
  if ((x = s.match(/^(\d{1,2}):(\d{2})$/))) return +x[2] > 59 ? NaN : +x[1] * 60 + +x[2];
  if ((x = s.match(/^(\d*[.,]?\d+)(?:hrs?|h)?$/))) {
    const hrs = parseFloat(x[1].replace(",", "."));
    return hrs > 16 ? NaN : Math.round(hrs * 60);
  }
  return NaN;
}

// Hours for one day (one column of a time table). All results in minutes.
export function dayHours(v, { subtractBreak = false } = {}) {
  const issues = [];
  const t = {};
  for (const k of ["DepartureTime", "ArrivalTime", "WorkBegins", "WorkEnd", "Return"]) {
    const val = parseClock(v[k]);
    if (Number.isNaN(val)) { issues.push({ key: k, value: v[k] }); t[k] = null; } else t[k] = val;
  }
  let brk = parseBreak(v.BreakTime);
  if (Number.isNaN(brk)) { issues.push({ key: "BreakTime", value: v.BreakTime }); brk = null; }
  const span = (a, b) => (a == null || b == null) ? null : ((b - a + 1440) % 1440);   // crosses midnight if needed
  const out = span(t.DepartureTime, t.ArrivalTime), back = span(t.WorkEnd, t.Return);
  const travel = (out || 0) + (back || 0);
  let working = span(t.WorkBegins, t.WorkEnd) || 0;
  if (subtractBreak && brk) working = Math.max(0, working - brk);
  let gap = 0;
  if (t.ArrivalTime != null && t.WorkBegins != null) {
    if (t.WorkBegins >= t.ArrivalTime) gap = t.WorkBegins - t.ArrivalTime;
    else issues.push({ key: "WorkBegins", value: v.WorkBegins, why: "is earlier than Arrival" });
  }
  const other = (brk || 0) + gap;
  return { travel, working, other, total: travel + working + other, issues };
}

export function formatHours(min, format = "decimal") {
  if (format === "h:mm") return `${Math.floor(min / 60)}:${String(Math.round(min % 60)).padStart(2, "0")}`;
  return (min / 60).toFixed(2);
}

export const HOURS_ROWS_PER_PAGE = 30;

// The signature row (statement + engineer / customer boxes), in the same place as on the report pages.
function drawSignRow(page, W, X0, X1, font, bold) {
  const black = rgb(0, 0, 0), lw = 0.6;
  const stmt = "By signing the present report, the customer endorses the contents and confirms that the above mentioned work has been completed";
  const ss = 6.5;
  page.drawText(stmt, { x: (W - bold.widthOfTextAtSize(stmt, ss)) / 2, y: 118, size: ss, font: bold, color: black });
  const mid = X0 + (X1 - X0) * 0.49;
  page.drawRectangle({ x: X0, y: 60, width: X1 - X0, height: 18, borderColor: black, borderWidth: lw });
  page.drawRectangle({ x: X0, y: 42, width: X1 - X0, height: 18, borderColor: black, borderWidth: lw });
  page.drawLine({ start: { x: mid, y: 42 }, end: { x: mid, y: 78 }, thickness: lw, color: black });
  page.drawText("Sinico engineer", { x: X0 + 2, y: 66, size: 7, font: bold, color: black });
  page.drawText("CUSTOMER SIGNATURE FOR ACCEPTANCE", { x: mid + 7, y: 66, size: 7, font: bold, color: black });
  return [
    { who: "engineer", page, rect: { x: X0 + 1.5, y: 43.5, width: mid - X0 - 3, height: 15 } },
    { who: "customer", page, rect: { x: mid + 1.5, y: 43.5, width: X1 - mid - 3, height: 15 } },
  ];
}

// Hours summary page(s): one row per day with travel / working / other / total, and grand totals.
async function drawHoursSummary(doc, summary, { jobNumber }) {
  if (!summary || !summary.days || !summary.days.length) return [];
  const { width: W, height: H } = doc.getPage(0).getSize();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const black = rgb(0, 0, 0), grey = rgb(0.35, 0.35, 0.35), shade = rgb(0.93, 0.93, 0.93), lw = 0.6;
  const X0 = 20, X1 = W - 26, RH = 16;
  const fmt = (m) => formatHours(m, summary.format);
  const unit = summary.format === "h:mm" ? "h:mm" : "hours";
  // columns: Date | Day | Travel | Working | Other | Total
  const widths = [0.22, 0.18, 0.15, 0.15, 0.15, 0.15].map(f => f * (X1 - X0));
  const xs = widths.reduce((a, w) => (a.push(a[a.length - 1] + w), a), [X0]);
  const heads = ["Date", "Time table / day", `Travel (${unit})`, `Working (${unit})`, `Other (${unit})`, `Total (${unit})`];
  const nPages = Math.ceil(summary.days.length / HOURS_ROWS_PER_PAGE);
  const boxes = [];
  const cell = (page, i, y, s, f, size, align) => {
    const w = f.widthOfTextAtSize(s, size);
    const x = align === "left" ? xs[i] + 4 : xs[i] + (widths[i] - w) / 2;
    page.drawText(s, { x, y: y + (RH - size * 0.7) / 2, size, font: f, color: black });
  };
  const row = (page, y, vals, f, fill) => {
    if (fill) page.drawRectangle({ x: X0, y, width: X1 - X0, height: RH, color: fill });
    page.drawRectangle({ x: X0, y, width: X1 - X0, height: RH, borderColor: black, borderWidth: lw });
    for (let i = 1; i < xs.length - 1; i++) page.drawLine({ start: { x: xs[i], y }, end: { x: xs[i], y: y + RH }, thickness: lw, color: black });
    vals.forEach((s, i) => cell(page, i, y, s, f, 8, i < 2 ? "left" : "center"));
  };
  for (let p = 0; p < nPages; p++) {
    const page = doc.addPage([W, H]);
    page.drawText("JOB REPORT – HOURS SUMMARY", { x: X0, y: H - 46, size: 12, font: bold, color: black });
    if (jobNumber) { const s = `Job Number ${jobNumber}`; page.drawText(s, { x: X1 - bold.widthOfTextAtSize(s, 9), y: H - 44, size: 9, font: bold, color: black }); }
    page.drawLine({ start: { x: X0, y: H - 56 }, end: { x: X1, y: H - 56 }, thickness: lw, color: black });
    const notes = [
      "Travel = Departure to Arrival + Work end to Return",
      `Working = Work begins to Work end${summary.subtractBreak ? ", minus break time" : ""}`,
      "Other = Break time + any wait between Arrival and Work begins",
    ];
    notes.forEach((s, i) => page.drawText(s, { x: X0, y: H - 70 - i * 10, size: 7, font, color: grey }));
    let y = H - 112;
    row(page, y, heads, bold, shade);
    const slice = summary.days.slice(p * HOURS_ROWS_PER_PAGE, (p + 1) * HOURS_ROWS_PER_PAGE);
    for (const d of slice) {
      y -= RH;
      row(page, y, [d.date || "–", `Table ${d.table}, day ${d.col}`, fmt(d.travel), fmt(d.working), fmt(d.other), fmt(d.total)], font);
    }
    if (p === nPages - 1) {
      y -= RH + 4;
      const T = summary.totals;
      row(page, y, ["TOTAL", `${summary.days.length} day${summary.days.length === 1 ? "" : "s"}`, fmt(T.travel), fmt(T.working), fmt(T.other), fmt(T.total)], bold, shade);
    }
    const s = `Hours summary ${p + 1} / ${nPages}`;
    page.drawText(s, { x: X1 - bold.widthOfTextAtSize(s, 7), y: 28, size: 7, font: bold, color: black });
    boxes.push(...drawSignRow(page, W, X0, X1, font, bold));
  }
  return boxes;
}

// ---------------------------------------------------------------- additional time sheets
// Extra 7-day tables (for jobs longer than the report's own tables) are drawn on added pages in the
// report's style, up to 4 tables per page, each page with its own engineer / customer signature row.
// Their values are stored under names like X1_ArrivalTime_Col3 (table 1 of the extra ones, column 3).
export const EXTRA_TABLES_PER_PAGE = 4;
export const extraFieldName = (t, key, col) => `X${t}_${key}_Col${col}`;

async function drawExtraSheets(doc, count, values, { gridFont, firstExtraTableNo, jobNumber }) {
  if (!count) return [];
  const { width: W, height: H } = doc.getPage(0).getSize();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const black = rgb(0, 0, 0), grey = rgb(0.35, 0.35, 0.35), lw = 0.6;
  const X0 = 20, X1 = W - 26, LW = 88, RH = 18;
  const colW = (X1 - X0 - LW) / 7;
  const nPages = Math.ceil(count / EXTRA_TABLES_PER_PAGE);
  const boxes = [];
  const rightText = (page, s, size, f, y) => page.drawText(s, { x: X1 - f.widthOfTextAtSize(s, size), y, size, font: f, color: black });
  for (let p = 0; p < nPages; p++) {
    const page = doc.addPage([W, H]);
    page.drawText("JOB REPORT – ADDITIONAL TIME SHEET", { x: X0, y: H - 46, size: 12, font: bold, color: black });
    if (jobNumber) rightText(page, `Job Number ${jobNumber}`, 9, bold, H - 44);
    page.drawLine({ start: { x: X0, y: H - 56 }, end: { x: X1, y: H - 56 }, thickness: lw, color: black });
    for (let k = 0; k < EXTRA_TABLES_PER_PAGE; k++) {
      const idx = p * EXTRA_TABLES_PER_PAGE + k;
      if (idx >= count) break;
      const top = H - 82 - k * (7 * RH + 26);
      page.drawText(`Time table ${firstExtraTableNo + idx}`, { x: X0, y: top + 5, size: 7.5, font: bold, color: grey });
      for (let r = 0; r < GRID_ROWS.length; r++) {
        const row = GRID_ROWS[r];
        const y = top - (r + 1) * RH;
        page.drawRectangle({ x: X0, y, width: X1 - X0, height: RH, borderColor: black, borderWidth: lw });
        page.drawText(row.label, { x: X0 + 3, y: y + 6, size: 8, font, color: black });
        for (let c = 0; c < 7; c++) {
          const cx = X0 + LW + c * colW;
          page.drawLine({ start: { x: cx, y }, end: { x: cx, y: y + RH }, thickness: lw, color: black });
          const raw = values[extraFieldName(idx + 1, row.key, c + 1)];
          if (!raw || !raw.trim()) continue;
          let s = (await cleanForPdf(raw)).replace(/\s+/g, " ").trim();
          while (s && font.widthOfTextAtSize(s, gridFont) > colW - 3) s = s.slice(0, -1);
          const w = font.widthOfTextAtSize(s, gridFont);
          page.drawText(s, { x: cx + (colW - w) / 2, y: y + (RH - gridFont * 0.7) / 2, size: gridFont, font, color: black });
        }
      }
    }
    rightText(page, `Additional sheet ${p + 1} / ${nPages}`, 7, bold, 28);
    boxes.push(...drawSignRow(page, W, X0, X1, font, bold));
  }
  return boxes;
}

// ---------------------------------------------------------------- extra pages
// Checks a PDF the user wants to add and returns its page count.
export async function inspectPdf(bytes) {
  let src;
  try { src = await PDFDocument.load(bytes, { ignoreEncryption: true }); }
  catch { throw new Error("This PDF couldn't be read. It may be damaged."); }
  if (src.isEncrypted) throw new Error("This PDF is password-protected, so it can't be added.");
  return src.getPageCount();
}

// Adds photos and PDFs after the report pages. Photos are placed on pages the same size as the report.
async function appendAttachments(doc, attachments, photosPerPage) {
  if (!attachments || !attachments.length) return;
  const first = doc.getPage(0).getSize();
  const per = [1, 2, 4].includes(photosPerPage) ? photosPerPage : 1;
  let i = 0;
  while (i < attachments.length) {
    const a = attachments[i];
    if (a.kind === "pdf") {
      const src = await PDFDocument.load(a.bytes, { ignoreEncryption: true });
      try { src.getForm().flatten(); } catch { /* no form, or nothing to flatten */ }
      const pages = await doc.copyPages(src, src.getPageIndices());
      pages.forEach(p => doc.addPage(p));
      i++;
      continue;
    }
    const group = [];
    while (i < attachments.length && attachments[i].kind === "image" && group.length < per) group.push(attachments[i++]);
    const page = doc.addPage([first.width, first.height]);
    const m = 30, gap = 12;
    const cols = per === 4 ? 2 : 1, rows = per === 1 ? 1 : 2;
    const cw = (first.width - 2 * m - (cols - 1) * gap) / cols;
    const ch = (first.height - 2 * m - (rows - 1) * gap) / rows;
    for (let k = 0; k < group.length; k++) {
      const img = await doc.embedJpg(group[k].bytes);
      const col = k % cols, row = Math.floor(k / cols);
      const s = Math.min(cw / img.width, ch / img.height);
      const w = img.width * s, h = img.height * s;
      const cx = m + col * (cw + gap), cyTop = first.height - m - row * (ch + gap);
      page.drawImage(img, { x: cx + (cw - w) / 2, y: cyTop - ch + (ch - h) / 2, width: w, height: h });
    }
  }
}

export async function sha256(bytes) {
  const h = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, "0")).join("");
}
