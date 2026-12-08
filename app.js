import { GRID_ROWS, makeFillable, readModel, buildPdf, measureColumn, fitsCell, openWithPdfjs, sha256, inspectPdf,
         extraFieldName, EXTRA_TABLES_PER_PAGE, dayHours, formatHours, HOURS_ROWS_PER_PAGE, looksLikeJobReport } from "./core.js";

// ---------------------------------------------------------------- settings (from settings.js, editable on GitHub)
const DEFAULTS = {
  customerStatement: "Hand the phone to the customer. Please check the report below. By signing, the customer endorses the contents and confirms that the above mentioned work has been completed.",
  signButtonText: "Customer: sign for acceptance",
  dateFormat: "MM/DD/YY",
  timeFormat: "24h",
  showTodayNowButtons: true,
  timeBoxTextSize: 9,
  jobPerformedTextSize: 10,
  requireAtLeastOneDate: false,
  requiredTimeBoxes: [],
  requireJobPerformed: false,
  photosPerPage: 1,
  photoQuality: 0.8,
  fileName: "Job_{job}_signed",
  showHoursSummary: true,
  hoursFormat: "decimal",
  subtractBreakFromWorking: false,
};
const ROW_KEYS = GRID_ROWS.map(r => r.key);
const isText = (v) => typeof v === "string" && v.trim().length > 0;
const isBool = (v) => typeof v === "boolean";
const between = (lo, hi) => (v) => typeof v === "number" && v >= lo && v <= hi;
const RULES = {
  customerStatement: [isText, "some text in quote marks"],
  signButtonText: [isText, "some text in quote marks"],
  dateFormat: [(v) => ["MM/DD/YY", "MM/DD/YYYY", "DD/MM/YY", "DD/MM/YYYY", "YYYY-MM-DD"].includes(v), '"MM/DD/YY", "MM/DD/YYYY", "DD/MM/YY", "DD/MM/YYYY" or "YYYY-MM-DD"'],
  timeFormat: [(v) => ["military", "24h", "12h"].includes(v), '"military", "24h" or "12h"'],
  showTodayNowButtons: [isBool, "true or false (no quote marks)"],
  timeBoxTextSize: [between(6, 12), "a number from 6 to 12"],
  jobPerformedTextSize: [between(7, 14), "a number from 7 to 14"],
  requireAtLeastOneDate: [isBool, "true or false (no quote marks)"],
  requiredTimeBoxes: [(v) => Array.isArray(v) && v.every(x => ROW_KEYS.includes(x)), "a list like [\"Date\", \"ArrivalTime\"] using: " + ROW_KEYS.join(", ")],
  requireJobPerformed: [isBool, "true or false (no quote marks)"],
  photosPerPage: [(v) => [1, 2, 4].includes(v), "1, 2 or 4"],
  photoQuality: [between(0.5, 0.95), "a number from 0.5 to 0.95"],
  fileName: [isText, "some text in quote marks"],
  showHoursSummary: [isBool, "true or false (no quote marks)"],
  hoursFormat: [(v) => v === "decimal" || v === "h:mm", '"decimal" or "h:mm"'],
  subtractBreakFromWorking: [isBool, "true or false (no quote marks)"],
};
function loadSettings() {
  const raw = window.APP_SETTINGS;
  const problems = [];
  const cfg = { ...DEFAULTS };
  if (window.__settingsErrors && window.__settingsErrors.length) {
    const e = window.__settingsErrors[0];
    problems.push(`settings.js has a typing mistake near line ${e.line} (often a missing quote mark " or comma). All built-in settings are being used until it's fixed.`);
  } else if (!raw || typeof raw !== "object") {
    problems.push("settings.js couldn't be loaded. Built-in settings are being used.");
  }
  if (raw && typeof raw === "object") {
    for (const [k, v] of Object.entries(raw)) {
      if (!(k in RULES)) { problems.push(`"${k}" isn't a setting the app knows. Check the spelling.`); continue; }
      const [ok, hint] = RULES[k];
      if (ok(v)) cfg[k] = v;
      else problems.push(`"${k}" should be ${hint}. Using the built-in value for now.`);
    }
  }
  return { cfg, problems };
}
const { cfg: CFG, problems: SETTINGS_PROBLEMS } = loadSettings();
const APP_VERSION = "2.0";

// If the page and the code come from different updates, say so instead of failing silently.
const PAGE_OK = ["extras-list", "settings-warn", "dash", "schedule", "incoming"].every(id => !!document.getElementById(id));
if (!PAGE_OK) {
  alert("This app update didn't install completely (index.html is an older version). Upload the new index.html to GitHub, then open the app online, close it fully and open it again.");
}

// ---------------------------------------------------------------- storage (IndexedDB, on this device only)
const DB = (() => {
  let dbp;
  const open = () => dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open("job-report-sign", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kv");
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const tx = async (mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction("kv", mode);
      const req = fn(t.objectStore("kv"));
      t.oncomplete = () => res(req && req.result);
      t.onerror = () => rej(t.error);
    });
  };
  return {
    get: (k) => tx("readonly", s => s.get(k)),
    set: (k, v) => tx("readwrite", s => s.put(v, k)),
    del: (k) => tx("readwrite", s => s.delete(k)),
  };
})();

// ---------------------------------------------------------------- state
let S = null;      // current report session
let model = null;  // field layout of the current report
const $ = (id) => document.getElementById(id);
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v === true) e.setAttribute(k, "");
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null) e.append(k.nodeType ? k : document.createTextNode(k));
  return e;
};

let saveTimer = null;
function persist(now = false) {
  if (!S) return;
  S.updatedAt = Date.now();
  clearTimeout(saveTimer);
  const go = () => DB.set("current", S).catch(e => console.error(e));
  if (now) return go();
  saveTimer = setTimeout(go, 400);
}

function show(id) {
  document.querySelectorAll(".screen").forEach(s => s.classList.toggle("active", s.id === id));
  window.scrollTo(0, 0);
  document.querySelectorAll(".doc-name").forEach(d => d.textContent = S ? S.displayName : "");
}
function busy(on, text = "Working…") { $("busy").hidden = !on; $("busy-text").textContent = text; }
let toastTimer;
function toast(msg, ms = 3200) {
  const t = $("toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, ms);
}

const STAGE_TEXT = {
  fill: "Filling in", review: "Waiting for customer signature", customer: "Waiting for customer signature", done: "Signed – ready to send",
};

// ---------------------------------------------------------------- home
// ---------------------------------------------------------------- dashboard
async function refreshDash() {
  $("app-version").textContent = `App version ${APP_VERSION}` + (SETTINGS_PROBLEMS.length ? " · settings need checking" : " · settings OK");
  const warn = $("settings-warn");
  warn.hidden = !SETTINGS_PROBLEMS.length;
  if (SETTINGS_PROBLEMS.length) {
    warn.innerHTML = "";
    warn.append(el("b", {}, "Check settings.js"), el("ul", {}, SETTINGS_PROBLEMS.map(p => el("li", {}, p))));
  }
  const cur = await DB.get("current");
  $("tile-report-sub").textContent = cur ? `${cur.displayName} · ${STAGE_TEXT[cur.stage] || "in progress"}` : "Fill in and get a report signed";
  const sched = await DB.get("schedule");
  $("tile-schedule-sub").textContent = sched ? `Updated ${new Date(sched.receivedAt).toLocaleDateString()} · ${sched.name}` : "No schedule loaded yet";
}
async function goDash() { if (S) await persist(true); show("dash"); await refreshDash(); }
document.querySelectorAll("[data-go=dash]").forEach(b => b.onclick = goDash);
$("tile-report").onclick = async () => { show("home"); await refreshHome(); };
$("tile-schedule").onclick = () => openSchedule();

async function refreshHome() {
  const cur = await DB.get("current");
  $("resume").hidden = !cur;
  if (cur) {
    $("resume-name").textContent = cur.displayName;
    $("resume-stage").textContent = `${STAGE_TEXT[cur.stage] || ""} · last change ${new Date(cur.updatedAt).toLocaleString()}`;
  }
}

$("open-file").addEventListener("change", async (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (f) await openPdf(f, f.name);
});

$("resume-go").onclick = async () => { S = await DB.get("current"); if (S) await enterStage(); };
$("resume-discard").onclick = async () => {
  if (!confirm("Discard the report in progress? Anything not yet sent will be lost.")) return;
  await DB.del("current"); S = null; refreshHome();
};
document.querySelectorAll("[data-go=home]").forEach(b => b.onclick = async () => { await persist(true); show("home"); refreshHome(); });

async function openPdf(blob, fileName) {
  const existing = await DB.get("current");
  if (existing) {
    const msg = existing.stage === "done"
      ? `Open this report? The signed "${existing.displayName}" will be removed from the app – make sure you've already shared or saved it.`
      : `"${existing.displayName}" is still in progress and not signed. Replace it with this report?`;
    if (!confirm(msg)) return;
  }
  busy(true, "Preparing report…");
  try {
    const raw = new Uint8Array(await blob.arrayBuffer());
    if (String.fromCharCode(...raw.slice(0, 5)) !== "%PDF-") throw new Error("This file isn't a PDF.");
    const { bytes, jobNumber } = await makeFillable(raw);
    const m = await readModel(bytes);
    if (!m.tables.length && !m.jobPerformed.length && !m.sigs.length)
      throw new Error("Couldn't find the time tables, Job Performed box or signature boxes in this PDF. Is it a Sinico job report?");
    const base = (fileName || "report.pdf").replace(/\.pdf$/i, "").replace(/_fillable$/i, "");
    S = {
      fileBase: base,
      displayName: jobNumber ? `Job ${jobNumber}` : base,
      jobNumber,
      bytes,
      values: m.values,
      sigs: { engineer: null, customer: null },
      attachments: [],
      stage: "fill",
      createdAt: Date.now(),
    };
    await persist(true);
    await enterStage();
  } catch (err) {
    console.error(err);
    alert(err.message || String(err));
  } finally { busy(false); }
}

// Reads the report's own fields, then adds any extra 7-day tables the user has added.
async function loadModel() {
  model = await readModel(S.bytes);
  model.baseTables = model.tables.length;
  for (let x = 1; x <= (S.extraTables || 0); x++) model.tables.push(extraTable(x));
}
function extraTable(x) {
  return {
    extra: x, page: null, table: x,
    cols: [1, 2, 3, 4, 5, 6, 7].map(c => ({ col: c, fields: Object.fromEntries(GRID_ROWS.map(r => [r.key, extraFieldName(x, r.key, c)])) })),
  };
}
const extraSheetPages = () => Math.ceil((S.extraTables || 0) / EXTRA_TABLES_PER_PAGE);

async function enterStage() {
  await loadModel();
  if (S.stage === "fill") { renderFill(); show("fill"); }
  else if (S.stage === "review" || S.stage === "customer") { await renderReview(); show("review"); }
  else if (S.stage === "done") { await renderDone(); show("done"); }
}

// ---------------------------------------------------------------- fill
const pad2 = (n) => String(n).padStart(2, "0");
const today = () => {
  const d = new Date(), D = pad2(d.getDate()), M = pad2(d.getMonth() + 1), Y = String(d.getFullYear()), y = Y.slice(2);
  return { "MM/DD/YY": `${M}/${D}/${y}`, "MM/DD/YYYY": `${M}/${D}/${Y}`, "DD/MM/YY": `${D}/${M}/${y}`, "DD/MM/YYYY": `${D}/${M}/${Y}`, "YYYY-MM-DD": `${Y}-${M}-${D}` }[CFG.dateFormat];
};
const nowTime = () => {
  const d = new Date();
  if (CFG.timeFormat === "military") return `${pad2(d.getHours())}${pad2(d.getMinutes())}`;
  if (CFG.timeFormat === "12h") { const h = d.getHours() % 12 || 12; return `${h}:${pad2(d.getMinutes())} ${d.getHours() < 12 ? "AM" : "PM"}`; }
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};
const buildOpts = (extra = {}) => ({ gridFont: CFG.timeBoxTextSize, jpFont: CFG.jobPerformedTextSize, attachments: S.attachments || [], photosPerPage: CFG.photosPerPage,
  extraTables: S.extraTables || 0, firstExtraTableNo: (model.baseTables || 0) + 1, jobNumber: S.jobNumber || "",
  hoursSummary: CFG.showHoursSummary ? computeHours() : null, ...extra });

// ---------------------------------------------------------------- hours
const TIME_KEYS = ["DepartureTime", "ArrivalTime", "WorkBegins", "BreakTime", "WorkEnd", "Return"];
const rowLabel = (k) => GRID_ROWS.find(r => r.key === k).label;
// Travel / working / other hours for every day that has times, across all time tables (in order).
function computeHours() {
  const days = [], issues = [];
  const totals = { travel: 0, working: 0, other: 0, total: 0 };
  model.tables.forEach((t, ti) => t.cols.forEach(c => {
    const v = {};
    for (const k of ROW_KEYS) v[k] = c.fields[k] ? (S.values[c.fields[k]] || "") : "";
    if (!TIME_KEYS.some(k => v[k].trim())) return;
    const h = dayHours(v, { subtractBreak: CFG.subtractBreakFromWorking });
    for (const i of h.issues) issues.push({ field: c.fields[i.key], text: `Time table ${ti + 1}, column ${c.col}: ${rowLabel(i.key)} "${i.value}" ${i.why || "isn't a time the app understands"}` });
    days.push({ date: v.Date.trim(), table: ti + 1, col: c.col, ...h });
    for (const k of Object.keys(totals)) totals[k] += h[k];
  }));
  return { days, totals, issues, format: CFG.hoursFormat, subtractBreak: CFG.subtractBreakFromWorking };
}
const summaryPages = () => {
  if (!CFG.showHoursSummary) return 0;
  const n = computeHours().days.length;
  return n ? Math.ceil(n / HOURS_ROWS_PER_PAGE) : 0;
};
const reportPageCount = () => model.pageCount + extraSheetPages() + summaryPages();

function updateHoursCard() {
  const card = $("hours-card");
  if (!card) return;
  const h = computeHours();
  const f = (m) => formatHours(m, CFG.hoursFormat);
  const unit = CFG.hoursFormat === "h:mm" ? "h:mm" : "hrs";
  document.querySelectorAll("input.unclear").forEach(i => i.classList.remove("unclear"));
  for (const i of h.issues) { const inp = document.querySelector(`input[data-field="${CSS.escape(i.field)}"]`); if (inp) inp.classList.add("unclear"); }
  card.innerHTML = "";
  card.append(...[
    el("div", { class: "hours-head" }, el("b", {}, "Hours summary"), el("span", { class: "muted small" }, h.days.length ? `${h.days.length} day${h.days.length === 1 ? "" : "s"}` : "no times yet")),
    el("div", { class: "hours-grid" },
      [["Travel", h.totals.travel], ["Working", h.totals.working], ["Other", h.totals.other], ["Total", h.totals.total]].map(([k, m]) =>
        el("div", { class: "hours-cell" + (k === "Total" ? " tot" : "") }, el("div", { class: "hv" }, f(m)), el("div", { class: "hk" }, `${k} (${unit})`)))),
    h.issues.length ? el("div", { class: "hours-issues" }, el("b", {}, "Check these entries (not counted):"), el("ul", {}, h.issues.slice(0, 8).map(i => el("li", {}, i.text)))) : null,
    el("div", { class: "muted small" }, CFG.showHoursSummary
      ? "Printed on its own page after the report, before any extra pages. Times as 0800 / 1800; break in hours (0.5 = 30 min)."
      : "Not printed (turned off in settings.js)."),
  ].filter(Boolean));
}

function renderFill() {
  const body = $("fill-body");
  body.innerHTML = "";

  if (model.tables.length) body.append(el("div", { class: "section-title" }, "Times"));
  model.tables.forEach((t, ti) => {
    const isLastExtra = t.extra && t.extra === S.extraTables;
    const headRight = t.extra
      ? el("span", {}, "additional sheet ",
          isLastExtra ? el("button", { class: "btn mini remove-tbl", type: "button", onclick: () => removeExtraTable() }, "Remove") : null)
      : el("span", {}, `page ${t.page}`);
    const card = el("div", { class: "card tbl-card" + (t.extra ? " extra-tbl" : "") },
      el("div", { class: "tbl-head" }, `Time table ${ti + 1}`, headRight));
    t.cols.forEach((c) => {
      const sum = el("span", { class: "col-sum" });
      const updateSum = () => {
        const vals = GRID_ROWS.map(r => (S.values[c.fields[r.key]] || "").trim());
        const n = vals.filter(Boolean).length;
        sum.innerHTML = "";
        sum.append(vals[0] ? el("b", {}, vals[0]) : "No date", ` · ${n}/${GRID_ROWS.length} filled`);
      };
      const rows = GRID_ROWS.map((r) => {
        const name = c.fields[r.key];
        if (!name) return null;
        const input = el("input", { type: "text", value: S.values[name] || "", autocomplete: "off", inputmode: r.key === "Date" ? "numeric" : "text",
          "aria-label": `${r.label}, column ${c.col}` });
        input.dataset.field = name;
        const check = async () => input.classList.toggle("bad", !(await fitsCell(input.value, 63, CFG.timeBoxTextSize)));
        input.addEventListener("input", () => { input.classList.remove("missing"); setValue(name, input.value); updateSum(); check(); updateHoursCard(); });
        check();
        let quick = el("span", { class: "spacer" });
        if (!CFG.showTodayNowButtons) quick = null;
        else if (r.key === "Date") quick = el("button", { class: "btn mini", type: "button", onclick: () => { input.value = today(); input.dispatchEvent(new Event("input")); } }, "Today");
        else if (r.key !== "BreakTime") quick = el("button", { class: "btn mini", type: "button", onclick: () => { input.value = nowTime(); input.dispatchEvent(new Event("input")); } }, "Now");
        return el("div", { class: "frow" }, el("label", {}, r.label), input, quick);
      });
      updateSum();
      card.append(el("details", { class: "col" },
        el("summary", {}, el("span", { class: "col-num" }, String(c.col)), sum),
        el("div", { class: "col-body" }, rows)));
    });
    body.append(card);
  });
  if (model.tables.length) {
    body.append(el("button", { class: "btn add-days", type: "button", onclick: addExtraTable }, "\uFF0B Add 7 more days"));
    if (S.extraTables) body.append(el("div", { class: "muted small add-note" },
      `Extra days print on ${extraSheetPages() === 1 ? "an additional time sheet" : extraSheetPages() + " additional time sheets"} after the report (up to ${EXTRA_TABLES_PER_PAGE} tables per sheet), with their own customer signature box.`));
    body.append(el("div", { class: "card hours-card", id: "hours-card" }));
    updateHoursCard();
  }

  if (model.jobPerformed.length) body.append(el("div", { class: "section-title" }, "Job performed"));
  model.jobPerformed.forEach((j) => {
    const card = el("div", { class: "card jp-card" }, el("h3", {}, `Job performed – page ${j.page}`));
    for (const side of ["left", "right"]) {
      const f = j[side];
      if (!f) continue;
      const meter = el("span", { class: "meter" });
      const warn = el("div", { class: "warn", hidden: true });
      const ta = el("textarea", { "aria-label": `Job performed page ${j.page}, ${side} column`, spellcheck: "true" });
      ta.value = S.values[f.name] || "";
      const measure = async () => {
        const { used, capacity } = await measureColumn(ta.value, f.width, f.height, CFG.jobPerformedTextSize);
        meter.textContent = `${used} / ${capacity} lines`;
        const over = used > capacity;
        meter.classList.toggle("over", over);
        warn.hidden = !over;
        warn.textContent = over ? `${used - capacity} line(s) won't fit on the printed report. ${side === "left" ? "Move some text to the right column." : "Shorten the text."}` : "";
      };
      ta.addEventListener("input", () => { setValue(f.name, ta.value); measure(); });
      measure();
      card.append(el("div", { class: "jp-col" },
        el("div", { class: "jp-label" }, side === "left" ? "Left column" : "Right column", meter), ta, warn));
    }
    body.append(card);
  });

  const sigPages = [...new Set(model.sigs.map(s => s.page))];
  body.append(el("div", { class: "section-title" }, "Signatures"));
  body.append(el("div", { class: "card sig-info" },
    sigPages.length
      ? `The customer signs once at the end. Their signature is placed in the customer signature box on ${sigPages.length === 1 ? "page " + sigPages[0] : "all " + sigPages.length + " pages"}${S.extraTables ? " and on the additional time sheets" : ""}. The engineer boxes are left blank.`
      : "No signature boxes were found on this report."));
}

function addExtraTable() {
  S.extraTables = (S.extraTables || 0) + 1;
  model.tables.push(extraTable(S.extraTables));
  persist(true);
  renderFill();
  const cards = document.querySelectorAll(".tbl-card");
  const card = cards[cards.length - 1];
  if (card) { card.querySelector("details").open = true; card.scrollIntoView({ block: "start", behavior: "smooth" }); }
  toast(`Time table ${model.tables.length} added (7 more days).`);
}

function removeExtraTable() {
  const x = S.extraTables;
  if (!x) return;
  const names = model.tables[model.tables.length - 1].cols.flatMap(c => Object.values(c.fields));
  const hasData = names.some(n => (S.values[n] || "").trim());
  if (hasData && !confirm(`Remove time table ${model.tables.length}? The times you've entered in it will be deleted.`)) return;
  names.forEach(n => delete S.values[n]);
  S.extraTables = x - 1;
  model.tables.pop();
  persist(true);
  renderFill();
}

function setValue(name, v) {
  S.values[name] = v;
  persist();
}

// Required fields (set in settings.js). Returns a list of what's missing.
function missingFields() {
  const missing = [];
  document.querySelectorAll(".frow input.missing").forEach(i => i.classList.remove("missing"));
  const mark = (name) => { const i = document.querySelector(`input[data-field="${CSS.escape(name)}"]`); if (i) { i.classList.add("missing"); i.closest("details").open = true; } };
  const val = (name) => (S.values[name] || "").trim();
  if (CFG.requireAtLeastOneDate) {
    const any = model.tables.some(t => t.cols.some(c => c.fields.Date && val(c.fields.Date)));
    if (!any) {
      missing.push("A date for at least one visit");
      const first = model.tables[0] && model.tables[0].cols[0];
      if (first && first.fields.Date) mark(first.fields.Date);
    }
  }
  if (CFG.requiredTimeBoxes.length) {
    model.tables.forEach((t, ti) => t.cols.forEach(c => {
      const started = ROW_KEYS.some(k => c.fields[k] && val(c.fields[k]));
      if (!started) return;
      for (const k of CFG.requiredTimeBoxes) {
        if (c.fields[k] && !val(c.fields[k])) {
          missing.push(`Time table ${ti + 1}, column ${c.col}: ${GRID_ROWS.find(r => r.key === k).label}`);
          mark(c.fields[k]);
        }
      }
    }));
  }
  if (CFG.requireJobPerformed) {
    const any = model.jobPerformed.some(j => ["left", "right"].some(s => j[s] && val(j[s].name)));
    if (!any) missing.push("Job performed (some text)");
  }
  return missing;
}

$("to-review").onclick = async () => {
  const missing = missingFields();
  if (missing.length) {
    alert("Please fill in before the customer review:\n\n• " + missing.slice(0, 12).join("\n• ") + (missing.length > 12 ? `\n…and ${missing.length - 12} more` : ""));
    const first = document.querySelector("input.missing");
    if (first) first.scrollIntoView({ block: "center" });
    return;
  }
  if (CFG.showHoursSummary) {
    const unclear = computeHours().issues;
    if (unclear.length && !confirm(`${unclear.length} time entr${unclear.length === 1 ? "y isn't" : "ies aren't"} understood, so ${unclear.length === 1 ? "it's" : "they're"} not counted in the hours summary:\n\n• ${unclear.slice(0, 6).map(i => i.text).join("\n• ")}\n\nContinue anyway?`)) {
      const inp = document.querySelector("input.unclear");
      if (inp) { inp.closest("details").open = true; inp.scrollIntoView({ block: "center" }); }
      return;
    }
  }
  S.stage = "review";
  await persist(true);
  await renderReview();
  show("review");
};

// ---------------------------------------------------------------- review / preview
async function renderPages(bytes, holder, reportPages = Infinity) {
  holder.innerHTML = "";
  const doc = await openWithPdfjs(bytes);
  const width = Math.min(holder.clientWidth || window.innerWidth - 24, 736);
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const base = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: (width / base.width) * dpr });
    const c = el("canvas", { width: Math.round(vp.width), height: Math.round(vp.height) });
    holder.append(c, el("div", { class: "page-label" }, `Page ${p} of ${doc.numPages}${p > reportPages ? " · extra page" : ""}`));
    await page.render({ canvasContext: c.getContext("2d"), viewport: vp }).promise;
  }
  doc.close();
}

async function renderReview() {
  $("review-title").textContent = "Customer review";
  $("review-step").innerHTML = "<b>2</b>/3";
  const note = $("review-note");
  note.className = "note customer";
  note.textContent = CFG.customerStatement;
  $("review-next").textContent = CFG.signButtonText;
  renderExtras();
  await refreshPreview();
}

async function refreshPreview() {
  busy(true, "Building preview…");
  try {
    const bytes = await buildPdf(S.bytes, S.values, S.sigs, buildOpts());
    await renderPages(bytes, $("review-pages"), reportPageCount());
  } catch (e) {
    console.error(e); alert("Couldn't build the preview: " + (e.message || e));
  } finally { busy(false); }
}

// ---------------------------------------------------------------- extra pages
function renderExtras() {
  const list = $("extras-list");
  list.innerHTML = "";
  const items = S.attachments || [];
  items.forEach((a, i) => {
    let thumb;
    if (a.kind === "image") {
      thumb = el("img", { alt: "" });
      thumb.src = URL.createObjectURL(new Blob([a.bytes], { type: "image/jpeg" }));
    } else thumb = el("div", { class: "pdf-ico" }, "PDF");
    const move = async (d) => {
      const j = i + d; [items[i], items[j]] = [items[j], items[i]];
      await persist(true); renderExtras(); await refreshPreview();
    };
    list.append(el("li", {},
      thumb,
      el("div", { class: "x-name" }, el("div", {}, a.name), el("span", { class: "muted small" }, a.kind === "pdf" ? `${a.pages} page${a.pages === 1 ? "" : "s"}` : "Photo")),
      el("button", { class: "x-btn", type: "button", "aria-label": "Move up", disabled: i === 0, onclick: () => move(-1) }, "\u2191"),
      el("button", { class: "x-btn", type: "button", "aria-label": "Move down", disabled: i === items.length - 1, onclick: () => move(1) }, "\u2193"),
      el("button", { class: "x-btn", type: "button", "aria-label": "Remove", onclick: async () => {
        if (!confirm(`Remove "${a.name}"?`)) return;
        items.splice(i, 1); await persist(true); renderExtras(); await refreshPreview();
      } }, "\u2715")));
  });
}

// Shrinks a photo to a sensible size (keeps the right way up) and returns JPEG bytes.
async function prepareImage(file) {
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: "from-image" }); }
  catch {
    bmp = await new Promise((res, rej) => {
      const img = new Image(); img.onload = () => res(img);
      img.onerror = () => rej(new Error(`"${file.name}" isn't an image type the app can open. Try a JPG or PNG.`));
      img.src = URL.createObjectURL(file);
    });
  }
  const max = 2000;
  const w0 = bmp.width, h0 = bmp.height;
  const s = Math.min(1, max / Math.max(w0, h0));
  const c = document.createElement("canvas");
  c.width = Math.round(w0 * s); c.height = Math.round(h0 * s);
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  const blob = await new Promise(r => c.toBlob(r, "image/jpeg", CFG.photoQuality));
  return new Uint8Array(await blob.arrayBuffer());
}

async function addExtras(files) {
  if (!files.length) return;
  busy(true, files.length > 1 ? `Adding ${files.length} files…` : "Adding…");
  const errors = [];
  S.attachments ||= [];
  for (const f of files) {
    try {
      const isPdf = f.type === "application/pdf" || /\.pdf$/i.test(f.name);
      if (isPdf) {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const pages = await inspectPdf(bytes);
        S.attachments.push({ kind: "pdf", name: f.name, bytes, pages });
      } else {
        const bytes = await prepareImage(f);
        const name = f.name && !/^image\.(jpe?g|png)$/i.test(f.name) ? f.name : `Photo ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
        S.attachments.push({ kind: "image", name, bytes });
      }
    } catch (e) { errors.push(`${f.name}: ${e.message || e}`); }
  }
  busy(false);
  await persist(true);
  renderExtras();
  await refreshPreview();
  if (errors.length) alert("Some files couldn't be added:\n\n" + errors.join("\n"));
}
$("extra-photo").addEventListener("change", (e) => { const f = [...e.target.files]; e.target.value = ""; addExtras(f); });
$("extra-file").addEventListener("change", (e) => { const f = [...e.target.files]; e.target.value = ""; addExtras(f); });

$("review-back").onclick = async () => {
  S.sigs = { engineer: null, customer: null };
  S.stage = "fill";
  await persist(true);
  renderFill(); show("fill");
};

$("review-next").onclick = () => {
  const n = model.sigs.filter(s => s.who === "customer").length;
  openPad({
    title: "Customer signature",
    sub: n ? `Will be placed in ${n === 1 ? "the signature box" : "all " + n + " customer boxes"}` : "",
    onAccept: async (sig) => {
      S.sigs.customer = sig;
      await finish();
    },
  });
};

// ---------------------------------------------------------------- finish
async function finish() {
  busy(true, "Locking report…");
  try {
    S.signedAt = Date.now();
    const out = await buildPdf(S.bytes, S.values, S.sigs, buildOpts({ signedAt: S.signedAt }));
    S.finalBytes = out;
    S.finalHash = await sha256(out);
    S.stage = "done";
    await persist(true);
    await renderDone();
    show("done");
  } catch (e) {
    console.error(e); alert("Couldn't create the signed PDF: " + (e.message || e));
  } finally { busy(false); }
}

function outName() {
  const d = new Date(S.signedAt || Date.now());
  const name = CFG.fileName
    .replace(/\{job\}/g, S.jobNumber || S.fileBase)
    .replace(/\{date\}/g, `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`)
    .replace(/[\\/:*?"<>|]+/g, "_").trim() || "report_signed";
  return name.replace(/\.pdf$/i, "") + ".pdf";
}

async function renderDone() {
  $("done-meta").textContent = `Signed ${new Date(S.signedAt).toLocaleString()} · ${outName()} · fingerprint ${S.finalHash.slice(0, 12)}`;
  $("share-btn").hidden = !(navigator.canShare && navigator.canShare({ files: [new File([new Uint8Array(1)], "x.pdf", { type: "application/pdf" })] }));
  busy(true, "Loading…");
  try { await renderPages(S.finalBytes, $("done-pages"), reportPageCount()); } finally { busy(false); }
}

$("share-btn").onclick = async () => {
  const file = new File([S.finalBytes], outName(), { type: "application/pdf" });
  try { await navigator.share({ files: [file], title: outName() }); }
  catch (e) { if (e.name !== "AbortError") toast("Sharing didn't work – use Save to phone instead."); }
};
$("save-btn").onclick = () => {
  const url = URL.createObjectURL(new Blob([S.finalBytes], { type: "application/pdf" }));
  const a = el("a", { href: url, download: outName() });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  toast("Saved to your Downloads folder.");
};
$("edit-again").onclick = async () => {
  if (!confirm("Edit this report? Both signatures will be removed and must be signed again.")) return;
  S.sigs = { engineer: null, customer: null };
  delete S.finalBytes; delete S.finalHash; delete S.signedAt;
  S.stage = "fill";
  await persist(true);
  renderFill(); show("fill");
};
$("new-report").onclick = async () => {
  if (!confirm("Start a new report? Make sure you've shared or saved this one first – it will be removed from the app.")) return;
  await DB.del("current"); S = null;
  show("home"); refreshHome();
};

// ---------------------------------------------------------------- signature pad
const pad = (() => {
  const canvas = $("pad-canvas");
  let strokes = [], current = null, onAccept = null;
  const ctx = canvas.getContext("2d");

  function resize() {
    const r = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
    redraw();
  }
  function drawStroke(c, s, w, h, scale, minW = 0) {
    if (!s.length) return;
    c.lineCap = "round"; c.lineJoin = "round"; c.strokeStyle = "#0b1f4d";
    if (s.length === 1) {
      c.beginPath(); c.arc(s[0].x * w, s[0].y * h, Math.max(1.4, minW / 2) * scale, 0, Math.PI * 2); c.fillStyle = "#0b1f4d"; c.fill(); return;
    }
    for (let i = 1; i < s.length; i++) {
      const a = s[i - 1], b = s[i];
      c.lineWidth = Math.max(1.6 + 1.6 * ((a.p + b.p) / 2), minW) * scale;
      c.beginPath(); c.moveTo(a.x * w, a.y * h);
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      c.quadraticCurveTo(a.x * w, a.y * h, mx * w, my * h);
      c.lineTo(b.x * w, b.y * h);
      c.stroke();
    }
  }
  function redraw() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const dpr = window.devicePixelRatio || 1;
    for (const s of strokes) drawStroke(ctx, s, canvas.width, canvas.height, dpr);
    if (current) drawStroke(ctx, current, canvas.width, canvas.height, dpr);
    $("pad-accept").disabled = !strokes.length;
    $("pad-hint").hidden = strokes.length > 0 || !!current;
  }
  const pt = (e) => {
    const r = canvas.getBoundingClientRect();
    const p = e.pointerType === "pen" && e.pressure ? e.pressure : 0.5;
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height, p };
  };
  canvas.addEventListener("pointerdown", (e) => { e.preventDefault(); canvas.setPointerCapture(e.pointerId); current = [pt(e)]; redraw(); });
  canvas.addEventListener("pointermove", (e) => {
    if (!current) return;
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of (evs.length ? evs : [e])) current.push(pt(ev));
    redraw();
  });
  const end = () => { if (current) { strokes.push(current); current = null; redraw(); } };
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);
  window.addEventListener("resize", () => { if (!$("pad").hidden) resize(); });

  // Export the ink only, cropped to its bounding box, as a high-resolution transparent PNG.
  function exportPng() {
    const r = canvas.getBoundingClientRect();
    const all = strokes.flat();
    const xs = all.map(p => p.x * r.width), ys = all.map(p => p.y * r.height);
    // The PDF box is only ~6 mm tall, so thicken the ink in proportion to the signature's size
    // to keep it clearly readable once it is shrunk to fit.
    const inkH = Math.max(...ys) - Math.min(...ys), inkW = Math.max(...xs) - Math.min(...xs);
    const minW = Math.max(inkH, inkW / 6) * 0.045;
    const m = 6 + minW;
    const x0 = Math.min(...xs) - m, x1 = Math.max(...xs) + m, y0 = Math.min(...ys) - m, y1 = Math.max(...ys) + m;
    const k = 3;
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round((x1 - x0) * k)); c.height = Math.max(1, Math.round((y1 - y0) * k));
    const cx = c.getContext("2d");
    cx.translate(-x0 * k, -y0 * k);
    for (const s of strokes) drawStroke(cx, s, r.width * k, r.height * k, k, minW);
    return c.toDataURL("image/png");
  }

  $("pad-clear").onclick = () => { strokes = []; current = null; redraw(); };
  $("pad-cancel").onclick = () => { $("pad").hidden = true; };
  $("pad-accept").onclick = async () => {
    if (!strokes.length) return;
    const png = exportPng();
    $("pad").hidden = true;
    await onAccept({ png, at: Date.now() });
  };
  return {
    open(opts) {
      strokes = []; current = null; onAccept = opts.onAccept;
      $("pad-title").textContent = opts.title; $("pad-sub").textContent = opts.sub || "";
      $("pad").hidden = false;
      requestAnimationFrame(resize);
    },
  };
})();
function openPad(opts) { pad.open(opts); }

// ---------------------------------------------------------------- start-up
async function checkShared() {
  const params = new URLSearchParams(location.search);
  if (!params.has("shared")) return false;
  history.replaceState(null, "", location.pathname);
  try {
    const cache = await caches.open("share-inbox");
    const res = await cache.match("incoming.pdf");
    if (!res) return false;
    const name = decodeURIComponent(res.headers.get("x-file-name") || "report.pdf");
    const blob = await res.blob();
    await cache.delete("incoming.pdf");
    await chooseIncoming(blob, name);
    return true;
  } catch (e) { console.error(e); return false; }
}

// A PDF shared into the app: ask whether it's a job report or the schedule (suggesting the likely one).
async function chooseIncoming(blob, name) {
  busy(true, "Opening…");
  let isReport = false;
  try { isReport = await looksLikeJobReport(new Uint8Array(await blob.arrayBuffer())); } finally { busy(false); }
  $("incoming-name").textContent = name;
  $("incoming-hint").textContent = isReport
    ? "This looks like a job report."
    : "This doesn't look like a job report. Save it as your schedule?";
  $("incoming-report").className = "btn big" + (isReport ? " primary" : "");
  $("incoming-schedule").className = "btn big" + (isReport ? "" : " primary");
  $("incoming-report").onclick = async () => { show("home"); await refreshHome(); await openPdf(blob, name); };
  $("incoming-schedule").onclick = async () => { await saveSchedule(blob, name); };
  $("incoming-cancel").onclick = goDash;
  show("incoming");
}

// ---------------------------------------------------------------- schedule
let schedZoom = 1;
const ZOOMS = [1, 1.5, 2, 3, 4];

async function saveSchedule(blob, name) {
  busy(true, "Saving schedule…");
  try {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (String.fromCharCode(...bytes.slice(0, 5)) !== "%PDF-") throw new Error("This file isn't a PDF.");
    const doc = await openWithPdfjs(bytes);
    const pages = doc.numPages; doc.close();
    await DB.set("schedule", { name, bytes, pages, receivedAt: Date.now() });
  } catch (e) {
    busy(false); alert("Couldn't load the schedule: " + (e.message || e)); return;
  }
  busy(false);
  toast("Schedule saved. It stays on this phone, offline, until you load a new one.");
  await openSchedule();
}

async function openSchedule() {
  show("schedule");
  const sched = await DB.get("schedule");
  $("sched-empty").hidden = !!sched;
  $("sched-share").hidden = !sched || !(navigator.canShare && navigator.canShare({ files: [new File([new Uint8Array(1)], "x.pdf", { type: "application/pdf" })] }));
  $("sched-zoom").hidden = !sched;
  $("sched-meta").textContent = sched ? `${sched.name} · updated ${new Date(sched.receivedAt).toLocaleString()}` : "No schedule loaded";
  await renderSchedule(sched);
}

async function renderSchedule(sched) {
  const holder = $("sched-pages");
  holder.innerHTML = "";
  $("zoom-level").textContent = `${Math.round(schedZoom * 100)}%`;
  if (!sched) return;
  busy(true, "Loading schedule…");
  try {
    const doc = await openWithPdfjs(sched.bytes);
    const fitW = Math.max(200, holder.clientWidth || window.innerWidth - 24);
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const base = page.getViewport({ scale: 1 });
      const cssW = fitW * schedZoom;
      let scale = (cssW / base.width) * dpr;
      // keep each picture within what a phone can draw
      const maxPx = 8000;
      scale = Math.min(scale, maxPx / base.width, maxPx / base.height);
      const vp = page.getViewport({ scale });
      const c = el("canvas", { width: Math.round(vp.width), height: Math.round(vp.height) });
      c.style.width = `${cssW}px`;
      holder.append(c);
      await page.render({ canvasContext: c.getContext("2d"), viewport: vp }).promise;
    }
    doc.close();
  } catch (e) { console.error(e); alert("Couldn't show the schedule: " + (e.message || e)); }
  finally { busy(false); }
}

$("sched-file").addEventListener("change", async (e) => {
  const f = e.target.files[0]; e.target.value = "";
  if (!f) return;
  const existing = await DB.get("schedule");
  if (existing && !confirm(`Replace the current schedule ("${existing.name}") with "${f.name}"?`)) return;
  await saveSchedule(f, f.name);
});
$("sched-share").onclick = async () => {
  const s = await DB.get("schedule");
  if (!s) return;
  try { await navigator.share({ files: [new File([s.bytes], s.name.endsWith(".pdf") ? s.name : s.name + ".pdf", { type: "application/pdf" })], title: s.name }); }
  catch (e) { if (e.name !== "AbortError") toast("Sharing didn't work on this phone."); }
};
const setZoom = async (dir) => {
  const i = ZOOMS.indexOf(schedZoom);
  const next = ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, i + dir))];
  if (next === schedZoom) return;
  schedZoom = next;
  await renderSchedule(await DB.get("schedule"));
};
// Turning the phone sideways gives a wide Gantt much more room: redraw to fit.
let schedResizeTimer;
window.addEventListener("resize", () => {
  if (!$("schedule").classList.contains("active")) return;
  clearTimeout(schedResizeTimer);
  schedResizeTimer = setTimeout(async () => renderSchedule(await DB.get("schedule")), 350);
});
$("zoom-in").onclick = () => setZoom(1);
$("zoom-out").onclick = () => setZoom(-1);

(async () => {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(e => console.warn("Offline mode unavailable:", e));
  }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if (!(await checkShared())) await refreshDash();
})();
