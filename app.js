import { GRID_ROWS, makeFillable, readModel, buildPdf, measureColumn, fitsCell, openWithPdfjs, sha256 } from "./core.js";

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
  fill: "Filling in", review: "Ready to review", customer: "Waiting for customer signature", done: "Signed – ready to send",
};

// ---------------------------------------------------------------- home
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

async function enterStage() {
  model = await readModel(S.bytes);
  if (S.stage === "fill") { renderFill(); show("fill"); }
  else if (S.stage === "review" || S.stage === "customer") { await renderReview(); show("review"); }
  else if (S.stage === "done") { await renderDone(); show("done"); }
}

// ---------------------------------------------------------------- fill
const pad2 = (n) => String(n).padStart(2, "0");
const today = () => { const d = new Date(); return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}/${String(d.getFullYear()).slice(2)}`; };
const nowTime = () => { const d = new Date(); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };

function renderFill() {
  const body = $("fill-body");
  body.innerHTML = "";

  if (model.tables.length) body.append(el("div", { class: "section-title" }, "Times"));
  model.tables.forEach((t, ti) => {
    const card = el("div", { class: "card tbl-card" },
      el("div", { class: "tbl-head" }, `Time table ${ti + 1}`, el("span", {}, `page ${t.page}`)));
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
        const check = async () => input.classList.toggle("bad", !(await fitsCell(input.value, 63)));
        input.addEventListener("input", () => { setValue(name, input.value); updateSum(); check(); });
        check();
        let quick = el("span", { class: "spacer" });
        if (r.key === "Date") quick = el("button", { class: "btn mini", type: "button", onclick: () => { input.value = today(); input.dispatchEvent(new Event("input")); } }, "Today");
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
        const { used, capacity } = await measureColumn(ta.value, f.width, f.height);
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
      ? `Engineer and customer each sign once at the end. Their signatures are placed in the signature boxes on ${sigPages.length === 1 ? "page " + sigPages[0] : "all " + sigPages.length + " pages"}.`
      : "No signature boxes were found on this report."));
}

function setValue(name, v) {
  S.values[name] = v;
  persist();
}

$("to-review").onclick = async () => {
  S.stage = "review";
  await persist(true);
  await renderReview();
  show("review");
};

// ---------------------------------------------------------------- review / preview
async function renderPages(bytes, holder) {
  holder.innerHTML = "";
  const doc = await openWithPdfjs(bytes);
  const width = Math.min(holder.clientWidth || window.innerWidth - 24, 736);
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const base = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: (width / base.width) * dpr });
    const c = el("canvas", { width: Math.round(vp.width), height: Math.round(vp.height) });
    holder.append(c, el("div", { class: "page-label" }, `Page ${p} of ${doc.numPages}`));
    await page.render({ canvasContext: c.getContext("2d"), viewport: vp }).promise;
  }
  doc.close();
}

async function renderReview() {
  const customer = S.stage === "customer";
  $("review-title").textContent = customer ? "Customer review" : "Review report";
  $("review-step").innerHTML = customer ? "<b>4</b>/4" : "<b>2</b>/4";
  const note = $("review-note");
  note.className = "note" + (customer ? " customer" : "");
  note.textContent = customer
    ? "Please check the report below. By signing, the customer endorses the contents and confirms that the above mentioned work has been completed."
    : "This is exactly how the finished report will look. Check it, then sign as the engineer and hand the phone to the customer.";
  $("review-next").textContent = customer ? "Customer: sign for acceptance" : "Engineer: sign";
  busy(true, "Building preview…");
  try {
    const bytes = await buildPdf(S.bytes, S.values, S.sigs);
    await renderPages(bytes, $("review-pages"));
  } finally { busy(false); }
}

$("review-back").onclick = async () => {
  if (S.sigs.engineer && !confirm("Going back to edit removes the engineer signature. Continue?")) return;
  S.sigs = { engineer: null, customer: null };
  S.stage = "fill";
  await persist(true);
  renderFill(); show("fill");
};

$("review-next").onclick = () => {
  const customer = S.stage === "customer";
  const n = model.sigs.filter(s => s.who === (customer ? "customer" : "engineer")).length;
  openPad({
    title: customer ? "Customer signature for acceptance" : "Engineer signature",
    sub: n ? `Will be placed in ${n === 1 ? "the signature box" : "all " + n + " " + (customer ? "customer" : "engineer") + " boxes"}` : "",
    onAccept: async (sig) => {
      if (!customer) {
        S.sigs.engineer = sig;
        S.stage = "customer";
        await persist(true);
        await renderReview();
        show("review");
        toast("Engineer signature added. Hand the phone to the customer.");
      } else {
        S.sigs.customer = sig;
        await finish();
      }
    },
  });
};

// ---------------------------------------------------------------- finish
async function finish() {
  busy(true, "Locking report…");
  try {
    S.signedAt = Date.now();
    const out = await buildPdf(S.bytes, S.values, S.sigs, { signedAt: S.signedAt });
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

function outName() { return `${S.jobNumber ? "Job_" + S.jobNumber : S.fileBase}_signed.pdf`; }

async function renderDone() {
  $("done-meta").textContent = `Signed ${new Date(S.signedAt).toLocaleString()} · ${outName()} · fingerprint ${S.finalHash.slice(0, 12)}`;
  $("share-btn").hidden = !(navigator.canShare && navigator.canShare({ files: [new File([new Uint8Array(1)], "x.pdf", { type: "application/pdf" })] }));
  busy(true, "Loading…");
  try { await renderPages(S.finalBytes, $("done-pages")); } finally { busy(false); }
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
    await openPdf(blob, name);
    return true;
  } catch (e) { console.error(e); return false; }
}

(async () => {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(e => console.warn("Offline mode unavailable:", e));
  }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if (!(await checkShared())) await refreshHome();
})();
