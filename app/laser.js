/* =====================================================================
   laser.js — the Laser page: compose the mark text for the design on
   screen and write it into a Keyence MD-X marking job (.MA3S).

   WHY IT WORKS THE WAY IT DOES

   The nine production jobs read off the marker on 2026-12-03 all mark a
   single text object holding the spec text plus two inline expansion
   codes that the MARKER fills in by itself, per mark:

       %4Y%02M%02D%02h01   date stamp
       %05C0C              5-digit footage / sequence counter

   So the per-pipe data is already handled inside the machine. What
   actually changes from order to order is the spec text, which is a
   recipe-level change. That is what this page produces.

   It starts from a template .MA3S that you load from your own disk, and
   it only ever replaces the job title and the text of one object. Laser
   power, speed, frequency, font, character size, position, the logo and
   every marking condition come from that template untouched.

   TWO THINGS IT DELIBERATELY DOES NOT DO

   1. No template ships with this tool. The repository is public, and the
      recipes carry customer designations and duty specs. Keep them on
      the SRTP share and load one when you need it.

   2. It does not re-fit the layout. The template's character size and
      mark area are copied as they are, so text appreciably longer than
      the template's will overflow the marking field. That is visible in
      Marking Builder Plus and nowhere else, which is why every generated
      file has to be opened there before it is transferred.
   ===================================================================== */

import { readMa3s, writeMa3s, verifyMa3s, CODES } from "./ma3s.js?v=20261211-1237";

let API = null;
let JOB = null;         // the loaded template, parsed
let JOB_NAME = "";      // the template's file name, for display
let JOB_BUF  = null;    // its bytes, kept here and not read back off the
                        // file input: every refresh() re-renders the page and
                        // replaces that element, and the new one holds no file.
let ERR = "";           // last load error
let OBJ = 0;            // which text object gets replaced
let OPTS = { date: true, counter: true, units: "FT" };
let TEXT = null;        // null = follow the design; a string = hand-edited
let TITLE = null;

export function init(api) { API = api; }

/* ------------------------------------------------------- compose text */

/* Build the mark text from the solved design. The engine already writes
   the three print lines (engine.js, section 14) and the product code;
   this assembles them the way the production recipes are assembled and
   swaps the "(Date Code & Footage)" placeholder for the real codes. */
export function composeText(R, opts) {
  if (!R) return "";
  const tail = [];
  if (opts.date)    tail.push(CODES.date);
  if (opts.counter) tail.push(opts.units === "M" ? CODES.counterM : CODES.counterFt);
  const codes = tail.join("  ");
  const dateOnly = opts.date ? CODES.date : "";
  const counterOnly = opts.counter ? (opts.units === "M" ? CODES.counterM : CODES.counterFt) : "";

  const l1 = R.printLine1 || "";
  const l2 = R.printLine2 || "";
  const l3 = R.printLine3 || "";

  /* CGH and FP-Flex print their own legend, and it already carries the
     date code in the first line, so it is assembled differently and the
     product code is left off — that is how the LP1025/1050/1075 jobs on
     the marker read. */
  const ownLegend = /LPG-Flex|FP-Flex/.test(l1);
  if (ownLegend) {
    let a = l1.replace(/\(Date Code: Year Month Day Hour\)/i, dateOnly);
    if (opts.date && a === l1) a = l1 + " " + dateOnly;
    let c = [a, l2, l3].filter(Boolean).join(" ");
    c = c.replace(/\(Date Code & Meters\)/i, "").replace(/\s{3,}/g, "  ");
    return (counterOnly ? c.trim() + "  " + counterOnly : c.trim());
  }

  const parts = [l1, R.productCode, l2, l3].filter(Boolean);
  let out = parts.join(" - ");
  const ph = /XXXXXXXXX01 \(Date Code & Footage\)/i;
  if (ph.test(out)) out = out.replace(ph, codes);
  else if (codes)   out = out + " - " + codes;
  return out.replace(/\s{3,}/g, "  ").trim();
}

function currentText() {
  if (TEXT != null) return TEXT;
  return composeText(API.solved(), OPTS);
}
function currentTitle() {
  if (TITLE != null) return TITLE;
  const R = API.solved();
  return R ? String(R.productCode || "SRTP job") : "SRTP job";
}

/* -------------------------------------------------------------- render */

const esc = s => API.esc(s);

export function laserHTML() {
  const R = API.solved();
  const text = currentText();
  const title = currentTitle();
  const ready = !!JOB;

  const tplBox = ERR
    ? `<div class="lzwarn">${esc(ERR)}</div>`
    : (!JOB
        ? `<div class="muted">No template loaded yet. A generated job copies its layout and
             marking conditions from a template, so one has to be loaded first.</div>`
        : `<table class="lztbl"><tbody>
             <tr><th>File</th><td>${esc(JOB_NAME)}</td></tr>
             <tr><th>Template job title</th><td>${esc(JOB.title)}</td></tr>
             <tr><th>Text objects</th><td>${JOB.textNodes.length}</td></tr>
             <tr><th>Logo</th><td>${JOB.logoName ? esc(JOB.logoName) + " (carried over)" : "none"}</td></tr>
           </tbody></table>
           ${JOB.textNodes.length > 1 ? `
           <label class="lzfld"><span>Replace the text of</span>
             <select id="lzObj">${JOB.textNodes.map((n, i) =>
               `<option value="${i}"${i === OBJ ? " selected" : ""}>Object ${i + 1} — ${esc(
                  (JOB.texts[i] || "").slice(0, 48) || "(empty)")}</option>`).join("")}
             </select></label>` : ""}
           <details class="lzdet"><summary>What the template marks now</summary>
             ${JOB.texts.map((t, i) => `<p class="lzmono lzsm">[${i + 1}] ${esc(t)}</p>`).join("")}
           </details>`);

  const over = JOB && JOB.texts[OBJ] != null
    ? text.length - JOB.texts[OBJ].length : 0;

  return `
  <div class="lz">
    <div class="lznote">
      <strong>Content only.</strong> This writes the text a job marks. It never
      arms or fires the laser, and it does not talk to the machine — it produces a
      file you transfer yourself with Marking Builder Plus.
      <br>Every generated job must be opened in Marking Builder Plus and checked
      before it is transferred. The layout is copied from the template and is not
      re-fitted, so longer text can overflow the mark area.
    </div>

    ${!R ? `<div class="lzwarn">There is no solved design on screen. Open the Designer,
             build a design, then come back — the mark text is composed from it.</div>` : ""}

    <h3 class="lzh">1 — Mark text</h3>
    <p class="muted">Composed from the design on screen. The two <span class="lzmono">%</span>
      codes are expanded by the marker itself on every mark: the date stamp from its
      clock and the five-digit counter from its own sequence. Nothing needs to be sent
      to the machine per pipe.</p>
    <div class="lzrow">
      <label class="lzchk"><input type="checkbox" id="lzDate" ${OPTS.date ? "checked" : ""}> Date code
        <span class="lzmono lzsm">${esc(CODES.date)}</span></label>
      <label class="lzchk"><input type="checkbox" id="lzCtr" ${OPTS.counter ? "checked" : ""}> Footage counter
        <span class="lzmono lzsm">%05C0C</span></label>
      <label class="lzfld"><span>Counter units</span>
        <select id="lzUnits">
          <option value="FT"${OPTS.units === "FT" ? " selected" : ""}>FT</option>
          <option value="M"${OPTS.units === "M" ? " selected" : ""}>M</option>
        </select></label>
      <button class="lzbtn" id="lzReset" type="button">Rebuild from the design</button>
    </div>
    <textarea id="lzText" class="lzmono" rows="5" spellcheck="false">${esc(text)}</textarea>
    <p class="muted lzsm" id="lzCount">${text.length} characters${
      JOB ? ` — the template marks ${JOB.texts[OBJ] != null ? JOB.texts[OBJ].length : 0}` +
            (over > 0 ? `, so this is <strong>${over} longer</strong>. Check it fits.` : ".") : "."}</p>

    <h3 class="lzh">2 — Job title</h3>
    <p class="muted">The name in the marker's job list. Titles already repeat on the
      machine — slots 0003 and 0017 are both <span class="lzmono">CGH LP1075</span> — so make
      this one say which design it is.</p>
    <input id="lzTitle" class="lzmono lzwide" value="${esc(title)}">

    <h3 class="lzh">3 — Template</h3>
    <p class="muted">Load a <span class="lzmono">.MA3S</span> whose layout and marking
      conditions already suit this pipe. Nothing is uploaded; the file is read in this
      browser. No template is shipped with this tool because the repository is public
      and the recipes carry customer designations.</p>
    <div class="lzrow">
      <input type="file" id="lzFile" accept=".MA3S,.ma3s">
    </div>
    ${tplBox}

    <h3 class="lzh">4 — Write the job</h3>
    <div class="lzrow">
      <button class="pri" id="lzGo" type="button"${ready ? "" : " disabled"}>Download .MA3S</button>
      <button class="lzbtn" id="lzCopy" type="button">Copy the text</button>
      <span id="lzMsg" class="muted"></span>
    </div>
    <p class="muted lzsm">The file is read back and checked after it is written. If the
      title or the text does not survive the round trip you get an error instead of a
      download.</p>
  </div>`;
}

/* --------------------------------------------------------------- wiring */

export function laserWire(refresh) {
  const $ = id => document.getElementById(id);
  const msg = (t, bad) => { const m = $("lzMsg"); if (m) { m.textContent = t; m.className = bad ? "bad" : "muted"; } };

  const ta = $("lzText");
  if (ta) ta.addEventListener("input", () => {
    TEXT = ta.value;
    /* Update the count in place rather than re-rendering, which would
       take the caret out of the textarea mid-sentence. */
    const c = $("lzCount");
    if (c) {
      const tl = JOB && JOB.texts[OBJ] != null ? JOB.texts[OBJ].length : null;
      const over = tl == null ? 0 : ta.value.length - tl;
      c.innerHTML = ta.value.length + " characters"
        + (tl == null ? "." : " — the template marks " + tl
            + (over > 0 ? ", so this is <strong>" + over + " longer</strong>. Check it fits." : "."));
    }
  });
  const ti = $("lzTitle");
  if (ti) ti.addEventListener("input", () => { TITLE = ti.value; });

  for (const [id, fn] of [
    ["lzDate",  el => { OPTS.date = el.checked; TEXT = null; }],
    ["lzCtr",   el => { OPTS.counter = el.checked; TEXT = null; }],
    ["lzUnits", el => { OPTS.units = el.value; TEXT = null; }],
    ["lzObj",   el => { OBJ = Number(el.value) || 0; }]
  ]) {
    const el = $(id);
    if (el) el.addEventListener("change", () => { fn(el); refresh(); });
  }

  const rb = $("lzReset");
  if (rb) rb.addEventListener("click", () => { TEXT = null; TITLE = null; refresh(); });

  const cp = $("lzCopy");
  if (cp) cp.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(currentText()); msg("Copied."); }
    catch (e) { msg("Could not reach the clipboard — select the text and copy it.", true); }
  });

  const fi = $("lzFile");
  if (fi) fi.addEventListener("change", async () => {
    const f = fi.files && fi.files[0];
    if (!f) return;
    ERR = ""; JOB = null; JOB_BUF = null; JOB_NAME = f.name; OBJ = 0;
    try {
      JOB_BUF = await f.arrayBuffer();
      JOB = await readMa3s(JOB_BUF);
    } catch (e) {
      ERR = "Could not read " + f.name + ": " + e.message;
    }
    refresh();
  });

  const go = $("lzGo");
  if (go) go.addEventListener("click", async () => {
    if (!JOB || !JOB_BUF) { msg("Load a template first.", true); return; }
    const title = currentTitle().trim();
    const text  = currentText();
    if (!title) { msg("A job title is required.", true); return; }
    if (!text.trim()) { msg("There is no mark text.", true); return; }
    go.disabled = true;
    msg("Writing…");
    try {
      const texts = JOB.textNodes.map((n, i) => (i === OBJ ? text : null));
      /* Re-read the template rather than reusing the parsed tree, so a
         second download after an edit cannot inherit the first one. */
      const fresh = await readMa3s(JOB_BUF);
      const blob  = await writeMa3s(fresh, { title, texts });
      await verifyMa3s(blob, { title, texts });
      const name = title.replace(/[\\/:*?"<>|]/g, "_").trim() || "untitled";
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = name + ".MA3S";
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      msg("Written and verified — now open it in Marking Builder Plus and check it.");
    } catch (e) {
      msg("Failed: " + e.message, true);
    }
    go.disabled = false;
  });
}
