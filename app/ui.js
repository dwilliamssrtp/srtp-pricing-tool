/* =====================================================================
   SRTP Pricing Tool v7 — UI layer
   ===================================================================== */
import {
  PIPE, PIPE_ORDER, MATERIALS, BRAID, XBRAIDS, LONGS, COUPLING_BY_NAME,
  TEMPS, API_NOMINAL, REEL_SP, REEL_HUB, REEL_T, REELS, PITCH_LADDER, SERVICE_LIFE,
  SPOOL_PIPE, SPOOL_SP, SPOOL_HUB, SPOOL_T, LONGS_LADDER, PSI_LADDER, matLabel,
  CGH_DESIGNS, cghInputs
} from "./data.js?v=20261211-1241";
import { solve, solveSpool, matKey, reelFit, SPOOL_MIN_D, MIN_BEND_D } from "./engine.js?v=20261211-1241";
import * as DB from "./db.js?v=20261211-1241";
import { initPages } from "./pages.js?v=20261211-1241";
import * as PARTSUI from "./partsui.js?v=20261211-1241";
import * as QUOTESUI from "./quotesui.js?v=20261211-1241";
import * as MDS from "./mds.js?v=20261211-1241";
import { optimise, designRules, checkDesign, SOFT } from "./optimise.js?v=20261211-1241";
import * as LASER from "./laser.js?v=20261211-1241";

/* The active price book and its prices, filled in at sign-in. */
let BOOK = null;
let SHEET_ROWS = [];              // full price sheet for the current book, incl. unpriced
let PRICES = { polymer: {}, braid: {}, coupling: {} };
let ME = null;                 // the signed-in profile
let BOOKS = [];                // all books this user may see
let CURRENT_DESIGN = null;     // {id,name,client} when a saved design is open
/* Snapshot of the inputs as last opened or saved. Comparing against it is
   what lets the save bar say the Designer no longer matches the stored
   design, instead of leaving you to guess. */
let BASELINE = null;
let DESIGN_ROWS = [], DESIGN_SEARCH = "";
/* Whether the Designs card is open. Collapsed it shows only the design that
   is open, which is the useful line once the saved list runs long. */
let DESIGNS_OPEN = true;
/* Which sheet the Designs card is showing: the saved list or the standard
   table. It is a panel swap inside the Designer, not a page of its own. */
let DESIGN_TAB = "saved";
/* Duty filters on the saved list: size, MAOP, temperature. Empty is "all". */
let DESIGN_FILTER = { size:"", psi:"", degF:"" };
/* Designs ticked for comparison, by id. */
let COMPARE = new Set();
/* Re-solving every saved design on each keystroke of the search box would be
   wasteful, so a health verdict is cached per design version and price book.
   Saving a design changes updated_at, which retires its entry by itself. */
const HEALTH = new Map();
/* Pass/fail for a saved design, judged by the SAME rules the Designer's own
   checklist uses, against the price book loaded now - so a design saved when
   it passed shows as failing once a rule or a price moves under it. */
function healthOf(d) {
  if (!d.inputs || !BOOK) return { state:"unknown", why:"Not checked yet." };
  const key = `${d.id}:${d.updated_at}:${BOOK.id}`;
  if (HEALTH.has(key)) return HEALTH.get(key);
  let v;
  try {
    const r = solve({ ...DEFAULTS, ...d.inputs, prices: PRICES });
    const bad = designRules(r).filter(x => !x.ok);
    const hard = bad.filter(x => x.hard).map(x => x.msg);
    const soft = bad.filter(x => !x.hard).map(x => x.msg);
    v = hard.length ? { state:"bad",  why:"Fails: " + hard.join("; ") }
      : soft.length ? { state:"warn", why:"Allowed, but: " + soft.join("; ") }
      :               { state:"ok",   why:"All design checks pass." };
  } catch (err) {
    v = { state:"unknown", why:"Could not be checked: " + err.message };
  }
  HEALTH.set(key, v);
  return v;
}
let AUTO_CFG = true;           // re-solve the braid when the duty changes
let AUTO_MODE = "cheapest";    // "cheapest" or "fewest_passes" - one or the other
let OPT_NOTE = "Set a size, pressure and temperature to configure.";
/* The braid fields as they were before the optimiser last overwrote them.
   Optimise now loads its answer straight into the inputs, including the
   closest-but-failing one, so a hand-tuned design can vanish on one click.
   Null when there is nothing to put back. */
let OPT_UNDO = null;
const BRAID_KEYS = ["xbraid", "pitch", "passes", "longs", "longsQty"];
const braidSnap = () => Object.fromEntries(BRAID_KEYS.map(k => [k, I[k]]));
const sameBraid = (x, y) => !!x && !!y && BRAID_KEYS.every(k => x[k] === y[k]);
/* One definition, because the button is rendered from two places: with the
   input grid when it is rebuilt, and injected next to the note when a duty
   edit re-solves the braid WITHOUT rebuilding the grid (rebuilding mid-edit
   recreates the box being typed in). */
const UNDO_BTN = '<button id="optUndo" type="button" style="margin-left:6px;'
  + 'padding:1px 7px;font-size:11px" title="Put back the braid, pitch, passes '
  + 'and longs you had before Optimise ran">Undo</button>';
let PAGES = null;              // top-level page controller, created at boot
const BUILD = "20261211-1241";           // stamped by bump.ps1 so a deploy is identifiable

/* ---------- formatting helpers ---------- */
const f = (v, d=2) => (v === null || v === undefined || v === "" || Number.isNaN(v))
  ? "—" : Number(v).toLocaleString(undefined,{minimumFractionDigits:d,maximumFractionDigits:d});
const f0 = v => f(v,0), f3 = v => f(v,3), f4 = v => f(v,4);
const money = (v,d=2) => (v===null||v===undefined||Number.isNaN(v)) ? "—" : "$"+f(v,d);
const esc = s => String(s==null?"":s).replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const pct = (v,d=1) => (v===null||v===undefined||Number.isNaN(v)) ? "—" : f(v*100,d)+"%";

/* tbl(headers, rows) — rows are arrays of {v, n, cls, span} or plain values. */
function tbl(head, rows, opts={}) {
  const h = head ? "<thead><tr>" + head.map(x => {
    const o = (typeof x === "object") ? x : {t:x};
    return `<th${o.n?' class="n"':''}${o.span?` colspan="${o.span}"`:""}>${esc(o.t)}</th>`;
  }).join("") + "</tr></thead>" : "";
  const b = "<tbody>" + rows.map(r => {
    if (r === "-") return `<tr><td colspan="${head?head.length:9}" style="padding:0;border-left:0;border-right:0"></td></tr>`;
    if (r && r.group) return `<tr class="grp2"><td colspan="${head?head.length:9}">${esc(r.group)}</td></tr>`;
    const cls = r && r.cls ? ` class="${r.cls}"` : "";
    const cells = (r && r.cells ? r.cells : r);
    return `<tr${cls}>` + cells.map(c => {
      const o = (c !== null && typeof c === "object") ? c : {v:c};
      const k = [o.n ? "n" : "", o.k ? "k" : "", o.cls || ""].filter(Boolean).join(" ");
      return `<td${k?` class="${k}"`:""}${o.span?` colspan="${o.span}"`:""}>${o.raw ? o.v : esc(o.v)}</td>`;
    }).join("") + "</tr>";
  }).join("") + "</tbody>";
  return `<div class="tw"><table${opts.cls?` class="${opts.cls}"`:""}>${h}${b}</table></div>`;
}
const tiles = arr => arr.map(t =>
  `<div class="tile${t.cls?" "+t.cls:""}"><em>${esc(t.k)}</em><b>${t.raw?t.v:esc(t.v)}</b>${t.s?`<s>${esc(t.s)}</s>`:""}</div>`
).join("");

/* =====================================================================
   state
   ===================================================================== */
const DEFAULTS = {
  client:"Test", lengthFt:1000, sizeKey:"2.875 DH", psi:3000, degF:221,
  service:"Oil ", sour:"Sweet", color:"White", years:20, app:"Flowline",
  xbraid:"TN 15-3 (4 Ends Up - Xbraids)", pitch:2.30, passes:1,
  longs:"TN 15-3 (6 Ends Up - Longs)", longsQty:40,
  tBraid:"KN 15-1 (4 EndsUp - Xbraids)", tPitch:8, tPasses:1,
  colorPct:0.03, margin:0.50, scrapPct:0.05,
  reelSP:144, reelHub:108, reelT:80, reelLenFt:0,
  priceBookId:null
};
const SPOOL_DEFAULTS = {
  sizeKey:"4.5", psi:500, lengthFt:25500, sp:144, hub:108, t:80,
  wtPerFt:4.36, packing:0.886973
};
let I = { ...DEFAULTS }, S = { ...SPOOL_DEFAULTS }, R = null, SR = null, TAB = "TDS";

const LS = "srtp-pricing-v7";
function save(){ try{ localStorage.setItem(LS, JSON.stringify({I,S,TAB})); }catch(e){} }
function load(){
  try{ const d = JSON.parse(localStorage.getItem(LS)||"null");
    if(d){ I={...DEFAULTS,...d.I}; S={...SPOOL_DEFAULTS,...d.S}; TAB=d.TAB||TAB; } }catch(e){}
}

/* The Designer guide rail folds away, and stays folded. `toggle` does not
   bubble, so the listener captures. */
const GUIDE_KEY = LS + "-guide";
document.addEventListener("toggle", e => {
  if (e.target && e.target.id === "guide")
    try { localStorage.setItem(GUIDE_KEY, e.target.open ? "1" : "0"); } catch (err) {}
}, true);
try {
  const g = document.getElementById("guide");
  if (g && localStorage.getItem(GUIDE_KEY) === "0") g.open = false;
} catch (e) {}

/* =====================================================================
   input section  (Inputs!A1:C17)
   ===================================================================== */
function field(label, key, kind, extra={}) {
  const id = "in_"+key, v = I[key];
  let ctl;
  if (kind === "select") {
    ctl = `<select id="${id}" data-k="${key}">` + extra.opts.map(o => {
      const [val,txt] = Array.isArray(o) ? o : [o,o];
      return `<option value="${esc(val)}"${String(val)===String(v)?" selected":""}>${esc(txt)}</option>`;
    }).join("") + `</select>`;
  } else {
    ctl = `<input id="${id}" data-k="${key}" type="number" value="${v}"${
      extra.step!==undefined?` step="${extra.step}"`:""}${extra.min!==undefined?` min="${extra.min}"`:""}>`;
  }
  return `<label for="${id}">${label}</label>${ctl}<div class="u">${extra.unit||""}</div>`;
}
/* A read-only read-out. It is written once with an id, then refreshed in place by
   updateDerived() — never by re-rendering the grid, which would destroy the control
   the user is typing in and reset their caret. */
const derived = (label, id, val, unit="") =>
  `<label>${esc(label)}</label><div class="derived" id="${id}" title="${esc(val)}">${esc(val)}</div><div class="u">${esc(unit)}</div>`;

function derivedValues(r) { return {
  d_lengthM:   f0(r.lengthM),
  d_bar:       f0(r.bar),
  d_degC:      f0(r.degC),
  d_hs:        r.h2s + " | " + r.co2,
  d_coupling:  r.couplingName || "no coupling tabulated",
  d_minPitch:  f(r.minPitch),
  d_maxLongs:  f0(r.maxLongs),
  d_longsPred: f(r.longsPrediction, 1),
  d_minD:      f(r.minD, 1) + "D",
  d_perReel:   f0(r.lenFinished) + " ft"
             + (r.reelFixed ? " of " + f0(r.reelMax) + " ft"
                            + (r.reelSpareFt ? " · " + f0(r.reelSpareFt) + " ft spare" : "")
                           : " (filled)")
};}
function updateDerived(r) {
  const v = derivedValues(r);
  for (const id in v) {
    const e = document.getElementById(id);
    if (e) { e.textContent = v[id]; e.title = v[id]; }
  }
  renderCheck(r);
  renderReels(r);
  showDirty();

  const g = document.getElementById("grp24t");
  if (g) g.innerHTML = "24-Tensile layer " +
    (I.app === "24-Tensile" ? "" : "&mdash; inactive, Application is " + esc(I.app));

  // The save bar's client box mirrors the Designer's Client Name; they are
  // one value, so typing in either keeps the other in step.
  const cb = document.getElementById("designClient");
  if (cb && document.activeElement !== cb) cb.value = I.client || "";
}

/* The optimiser enforces the design rules, but a HAND edit never went near
   them - coarsen the pitch yourself and nothing said the pipe had dropped
   below the 0.67 SF stress-rupture burst. It still clears the API minimum
   (2x MAOP) and still shows a burst far above the rating, so it reads as
   passing. This lists every rule against whatever is in the boxes right now,
   optimiser output or hand-typed alike, with the measured value beside the
   limit so a near miss is visible before it becomes a failure. */
const chkVal = (v, d) =>
    d.fmt === "text" ? String(v)
  : d.fmt === "pct"  ? (v * 100).toFixed(1) + "%"
  : d.fmt === "in"   ? v.toFixed(3)
  : d.fmt === "deg"  ? v.toFixed(1) + "°"
  : f0(v);

function renderCheck(r) {
  const host = document.getElementById("d_check");
  if (!host) return;
  host.innerHTML = `<div class="cap">Design check</div>` + designRules(r).map(d => {
    const state = d.ok ? "pass" : d.hard ? "fail" : "warn";
    const mark  = d.ok ? "✓" : d.hard ? "✗" : "!";
    const val   = d.fmt === "text"
      ? (d.ok ? esc(d.got) : `${esc(d.got)} → needs ${esc(d.need)}`)
      : `${chkVal(d.got, d)} ${d.cmp} ${chkVal(d.need, d)}`
        + (d.unit ? " " + d.unit : "");
    return `<div class="row ${state}"><span class="mk">${mark}</span>`
         + `<span>${esc(d.label)}</span><span class="num">${val}</span></div>`;
  }).join("");
}

/* Which reels this pipe can actually go on, and how much fits.

   Two things decide it: hub / pipe OD must be at least 20D (the Reels sheet
   minimum bend), and the wrap model says how many feet reach the flange OD.
   Listed for every reel on the master cost sheet rather than just the one
   selected, because the question is "which works", not "does this one".
   Click a row to select that reel. */
function renderReels(r) {
  const host = document.getElementById("d_reels");
  if (!host) return;
  if (!(r.jacketOD > 0)) { host.innerHTML = ""; return; }
  /* A set length per reel caps every candidate alike, so the comparison stays
     a comparison: the reel count is then what each one would actually ship,
     not what it could hold. */
  const perReel = Number(I.reelLenFt) > 0 ? Number(I.reelLenFt) : null;
  const rows = REELS.map(k => {
    const fit = reelFit(r.jacketOD, k.sp, k.hub, k.t);
    const cur = k.sp === I.reelSP && k.hub === I.reelHub && k.t === I.reelT;
    const onReel = perReel === null ? fit.capacity : Math.min(fit.capacity, perReel);
    const reels = fit.ok && onReel ? Math.ceil(r.lengthFt / onReel) : null;
    return { ...k, ...fit, cur, reels, onReel };
  });
  const best = rows.filter(x => x.ok).sort((a, b) => b.capacity - a.capacity)[0];
  host.innerHTML = `<div class="cap">Reel check &mdash; ${f0(r.lengthFt)} ft of `
    + `${f(r.jacketOD, 2)}&Prime; OD</div>`
    + rows.map(k => {
    const state = !k.ok ? "fail" : (k.cur ? "warn" : "pass");
    const mark  = k.cur ? "●" : (k.ok ? "✓" : "✗");
    const held = k.onReel < k.capacity
      ? `${f0(k.onReel)} of ${f0(k.capacity)} ft` : `${f0(k.capacity)} ft`;
    const right = k.ok
      ? `${held}${k.reels ? " · " + k.reels + " reel" + (k.reels > 1 ? "s" : "") : ""}`
      : `${f(k.bendD, 1)}D &lt; ${MIN_BEND_D}D`;
    return `<div class="row ${state}" data-reel="${k.sp}:${k.hub}:${k.t}"
              title="${k.ok ? "Bend " + f(k.bendD,1) + "D" : "Bend radius too tight for this pipe"}">`
         + `<span class="mk">${mark}</span><span>${esc(k.code.replace(/-/g, " / "))}</span>`
         + `<span class="num">${right}</span></div>`;
  }).join("")
    + (best ? `<p class="fin">Most on one reel: <b>${esc(best.code.replace(/-/g," / "))}</b>, `
            + `${f0(best.capacity)} ft.</p>`
            : `<p class="fin">No reel meets the ${MIN_BEND_D}D minimum bend for this pipe — <b>it cannot be reeled</b>.</p>`);
}

function renderInputs() {
  const r = R;
  document.getElementById("inputGrid").innerHTML = [
    `<div class="grp">Project information &mdash; design date ${new Date().toLocaleDateString()}</div>`,
    `<label for="in_client">Client Name</label>
     <input id="in_client" data-k="client" type="text" value="${esc(I.client)}" style="grid-column:2/-1">`,
    field("Application Request","lengthFt","num",{unit:"ft",min:1}),
    derived(" ","d_lengthM",f0(r.lengthM), "m"),
    field("SRTP Pipe Size","sizeKey","select",{opts:PIPE_ORDER,unit:"in"}),
    field("Pipe Pressure","psi","select",{opts:PSI_LADDER,unit:"psi"}),
    derived(" ","d_bar",f0(r.bar), "bar"),
    field("Pipe Temp","degF","select",{opts:TEMPS,unit:"°F"}),
    derived(" ","d_degC",f0(r.degC), "°C"),
    field("Service (fluid)","service","select",{opts:[["Oil ","Oil"],["Water","Water"],["Gas","Gas"]]}),
    field("Service (sour)","sour","select",{opts:["Sweet","Sour"]}),
    derived(" ","d_hs", r.h2s+" | "+r.co2),
    field("Application","app","select",{opts:["Flowline","24-Tensile","Downhole","LPG"]}),
    field("Jacket Color","color","select",{opts:["White","Yellow"]}),
    field("Years of Service","years","select",{opts:SERVICE_LIFE,unit:"yr"}),
    derived("Select Coupling Size","d_coupling", r.couplingName || "no coupling tabulated"),

    `<div class="grp">Reinforcement</div>`,
    `<label for="autoCfg">Auto-configure</label>
     <div class="ref" style="grid-column:2/-1;display:flex;gap:7px;align-items:center">
       <label style="display:flex;gap:7px;align-items:center;margin:0">
         <input id="autoCfg" type="checkbox"${AUTO_CFG ? " checked" : ""} style="width:auto">
         on duty change
       </label>
       <button id="optBtn" type="button" style="margin-left:auto;padding:3px 9px">Optimise now</button>
     </div>`,
    `<label for="autoMode">Optimise for</label>
     <select id="autoMode" style="grid-column:2/-1">
       <option value="cheapest"${AUTO_MODE === "cheapest" ? " selected" : ""}>Cheapest $/ft</option>
       <option value="two_pass"${AUTO_MODE === "two_pass" ? " selected" : ""}>Cheapest at 2 passes</option>
       <option value="fewest_passes"${AUTO_MODE === "fewest_passes" ? " selected" : ""}>Easiest to make &mdash; fewest passes</option>
     </select>`,
    `<label>&nbsp;</label><div class="derived" style="grid-column:2/-1">
       <span id="optFlash" class="ok"></span><span id="d_opt"
         title="${esc(OPT_NOTE)}">${esc(OPT_NOTE)}</span>${OPT_UNDO ? UNDO_BTN : ""}</div>`,
    `<div class="chk" id="d_check"></div>`,
    field("X-braid (hoop)","xbraid","select",{opts:XBRAIDS}),
    field("Pitch","pitch","select",{opts:PITCH_LADDER,unit:"in"}),
    derived("Minimum pitch (braid width × 12)","d_minPitch", f(r.minPitch), "in"),
    field("Number of Passes","passes","select",{opts:[1,2,3]}),
    field("Longs (longitudinal)","longs","select",{opts:LONGS}),
    field("Longs Qty / Reel","longsQty","select",{opts:LONGS_LADDER,unit:"ea"}),
    derived("Max longs that fit","d_maxLongs", f0(r.maxLongs), "ea"),
    derived("Longs prediction (Inputs!B52)","d_longsPred", f(r.longsPrediction,1), "ea"),

    `<div class="grp" id="grp24t">24-Tensile layer ${I.app==="24-Tensile"?"":"&mdash; inactive, Application is "+esc(I.app)}</div>`,
    field("Tensile braid","tBraid","select",{opts:XBRAIDS}),
    field("Tensile pitch","tPitch","num",{step:0.5,min:0.5,unit:"in"}),
    field("Tensile passes","tPasses","select",{opts:[1,2,3]}),

    `<div class="grp">Reel (MDS1!D28:I28)</div>`,
    field("Spool flange OD &mdash; SP","reelSP","select",{opts:REEL_SP,unit:"in"}),
    field("Hub diameter &mdash; HD","reelHub","select",{opts:REEL_HUB,unit:"in"}),
    field("Traverse &mdash; T","reelT","select",{opts:REEL_T,unit:"in"}),
    field("Set length per reel","reelLenFt","num",{step:50,min:0,unit:"ft"}),
    derived("Min bend ratio (HD / jacket OD)","d_minD", f(r.minD,1)+"D"),
    derived("Per reel / reel holds","d_perReel", derivedValues(r).d_perReel),
    `<div class="chk" id="d_reels"></div>`,

    `<div class="grp">Commercial</div>`,
    field("Color masterbatch %","colorPct","num",{step:0.005,min:0,unit:"frac"}),
    field("Target margin","margin","num",{step:0.01,min:0,unit:"frac"}),
    /* Scrap is not a design input and is deliberately NOT in this grid: it
       changes how much material has to be bought, not the pipe. Its control
       sits on the TDS tab, where the weights it moves are. */
  ].join("");
}

/* =====================================================================
   standard designs - the easiest-to-make configuration for every duty
   on the standard product table
   ===================================================================== */
/* Nominal size is what the table and the customer call it; design size is
   the pipe we actually build. The mapping was given for 2-5 inch; 6 inch is
   matched to 6.8 because that is the only pipe whose liner ID is the 5.6 in
   the table (PIPE["6.8"].Q), but it is an inference, not a given. */
/* Reels, for the standard table only - the Designer keeps its own picker.
   SP is the flange diameter in INCHES, so the reel's name in feet is SP/12:
   96 = 8 ft, 144 = 12 ft, 174 = 14.5 ft. */
const REEL_8    = { label:"8 ft",             sp:96,  hub:68,  t:56 };
const REEL_12   = { label:"12 ft",            sp:144, hub:108, t:80 };
/* HD148, not 120: at 120 the hub/OD ratio is 19.3D on the 6.23in pipe and
   17.6D on the 6.8in, both under the 20D bend minimum, so no 14.5 ft reel
   could be wound. 148 is also what the saved 6in designs already run. */
const REEL_145  = { label:"14.5 ft foreign",  sp:174, hub:148, t:80 };
const REEL_145D = { label:"14.5 ft domestic", sp:174, hub:148, t:92 };

const STD_SIZES = [
  { nom:'2"', design:"2.375", tableID:2.0, psis:[300,500,750,1500,2250,3000,3500],
    reels:[REEL_8, REEL_12] },
  { nom:'3"', design:"3.5",   tableID:3.0, psis:[300,500,750,1500,2250,3000],
    reels:[REEL_12] },
  { nom:'4"', design:"4.5",   tableID:4.0, psis:[300,500,750,1500,2250],
    reels:[REEL_12] },
  /* The 4.0 in design pipe, which is a product in its own right and not the
     4 in nominal above - that one is built on 4.5 in pipe. Same pressures and
     temperatures as the 4 in nominal, since the product table does not list
     this pipe separately. Its 4.15 in OD clears the 12 ft reel at 26.0D,
     where the 4.5 in pipe does not. */
  { nom:'4.0 in pipe', design:"4", tableID:3.42, title:'4.0 in design pipe — not the 4" nominal',
    psis:[300,500,750,1500,2250], reels:[REEL_12] },
  /* 5in and 6in ship on the 14.5 ft reels only. The 12 ft was dropped
     because its HD108 hub is 17.3D against the 6.23in pipe and 15.9D
     against the 6.8in, both under the 20D bend minimum. */
  { nom:'5"', design:"6",     tableID:5.0, psis:[300,500,750,1500,2250],
    reels:[REEL_145, REEL_145D] },
  { nom:'6"', design:"6.8",   tableID:5.6, psis:[300,500,750,1500,2250],
    reels:[REEL_145, REEL_145D] },
  /* CGH order sizes nobody else does, to their own approved datasheets, so
     these are transcribed recipes rather than anything the optimiser picks:
     one duty each at the 500 psi / 150 F their sheets carry, on the reel
     their sheet names. See CGH_DESIGNS for where each one came from. */
  ...CGH_DESIGNS.map(c => ({
    nom: `CGH ${c.code}`, design: c.sizeKey, tableID: null, cgh: c,
    title: `CGH ${c.code} \u2014 ${c.sizeKey} in pipe, fixed to their datasheet`,
    psis: [c.psi], temps: [c.degF],
    reels: [{ label:`SP${c.reel.sp}-HD${c.reel.hub}-T${c.reel.t}`,
              sp:c.reel.sp, hub:c.reel.hub, t:c.reel.t }]
  }))
];
const STD_TEMPS = [150, 185, 196, 221];
let STANDARD_ROWS = null;      // built on demand, then cached for the session
/* Same three duty filters as the saved list, over the standard table. */
let STD_FILTER = { nom:"", psi:"", degF:"" };
const visibleStandard = () => (STANDARD_ROWS || []).filter(d =>
     (!STD_FILTER.nom  || d.nom === STD_FILTER.nom)
  && (!STD_FILTER.psi  || String(d.psi)  === STD_FILTER.psi)
  && (!STD_FILTER.degF || String(d.degF) === STD_FILTER.degF));

/* A design that is GIVEN rather than searched for. CGH approved the braid,
   the pitch, the longs and the reel on their own datasheet, so there is
   nothing to optimise - the job here is to solve it and report the same
   checks the optimiser would have reported, so a row that has drifted out
   of spec still shows as such instead of silently reading "ok".

   Shaped like an optimise() result so the table does not care which it is. */
function fixedDesign(base, cgh) {
  const inputs = { ...base, ...cghInputs(cgh) };
  const r = solve({ ...inputs, prices:PRICES });
  const chk = checkDesign(r);
  const row = { inputs, costPerFt:r.costPerFt, burst:r.burstTotal,
                warnings:chk.soft, blockers:chk.hard, clean:chk.clean,
                angle:r.braidAngle, weight:r.weightPerFt, solved:r };
  /* Same allowance as the optimised rows: more longs than the bare
     circumference fits is tolerated, nothing else is. */
  const bad = chk.hard.concat(chk.soft.filter(m => m !== SOFT.LONGS_FIT));
  return bad.length
    ? { best:null, nearest:{ ...row, blockers:bad }, tried:[], considered:1 }
    : { best:row, nearest:null, tried:[row], considered:1 };
}

function buildStandard() {
  const rows = [];
  for (const sz of STD_SIZES)
    for (const psi of sz.psis)
      for (const degF of (sz.temps || STD_TEMPS)) {
        const base = { ...DEFAULTS, sizeKey:sz.design, psi, degF, app:"Flowline" };
        let res = null, err = null;
        /* In spec on everything except carrying more longs than the bare
           circumference fits, which is the one allowance the standard table
           makes - braid angle and minimum pitch are not negotiable here. */
        try {
          res = sz.cgh ? fixedDesign(base, sz.cgh)
                       : optimise({ ...base }, PRICES, { objective:"fewest_passes",
                           allowSoft:[SOFT.LONGS_FIT] });
        }
        catch (e) { err = e.message; }
        const hit = res && (res.best || res.nearest);
        /* The optimiser returns the braid it chose, not the finished pipe, so
           the design is solved once more to get the jacket OD the reel wrap
           is measured on. reelFit also reports the 20D bend minimum, which is
           what says whether a reel may be wound at all. */
        let reels = [];
        if (hit) {
          try {
            const solved = solve({ ...base, ...hit.inputs, prices:PRICES });
            reels = sz.reels.map(rl => {
              const fit = reelFit(solved.jacketOD, rl.sp, rl.hub, rl.t);
              return { ...rl, ft:Math.floor(fit.capacity || 0), ok:fit.ok,
                       bendD:fit.bendD, jacketOD:solved.jacketOD };
            });
          } catch (e) { reels = []; }
        }
        rows.push({ ...sz, psi, degF, err, reels,
          passes: hit ? hit.inputs.passes : null,
          clean: !!(res && res.best),
          inputs: hit ? { ...base, ...hit.inputs } : null,
          r: hit ? hit : null,
          blockers: res && !res.best && res.nearest ? res.nearest.blockers : [],
          warnings: hit && hit.warnings ? hit.warnings : [] });
      }
  STANDARD_ROWS = rows;
  return rows;
}

function standardHTML() {
  /* The whole table is 112 optimiser runs in about 300ms, so it is built on
     open rather than behind a button. Rebuild is there for after a price
     change, since the configurations are cached for the session. */
  if (!STANDARD_ROWS) buildStandard();
  const shown = visibleStandard();
  const rows = [];
  let lastNom = null;
  /* The index carried into data-std is the row's place in the FULL table, not
     in the filtered view, so Open still finds the right design. */
  shown.forEach(d => {
    const i = STANDARD_ROWS.indexOf(d);
    if (d.nom !== lastNom) {
      lastNom = d.nom;
      /* Counted off what is on show, not off the product table, or the
         header would still claim 7 pressures under a filter showing one. */
      const n = shown.filter(x => x.nom === d.nom).length;
      rows.push({ group: (d.title || `${d.nom} nominal — ${d.design} in design pipe`)
        + ` · ${n} dut${n === 1 ? "y" : "ies"}` });
    }
    const r = d.r;
    const status = d.err ? `<span class="bad">error</span>`
      : !r ? `<span class="bad">nothing configures</span>`
      : !d.clean ? `<span class="bad" title="${esc(d.blockers.join("; "))}">short</span>`
      : d.warnings.length ? `<span class="warn" title="${esc(d.warnings.join("; "))}">allowed</span>`
      : `<span class="ok">ok</span>`;
    rows.push({ cells: [
      { v:f0(d.psi)+" psi", n:1 },
      { v:f0(d.degF)+" \u00b0F", n:1 },
      r ? String(r.inputs.xbraid).replace(/ \(.*/, "") : "\u2014",
      { v: r ? f(r.inputs.pitch) : "\u2014", n:1 },
      { v: r ? String(r.inputs.passes) : "\u2014", n:1 },
      { v: r ? `${f0(r.inputs.longsQty)} \u00d7 ` + String(r.inputs.longs).replace(/ \(.*/, "") : "\u2014" },
      { v: r ? money(r.costPerFt) : "\u2014", n:1 },
      { v: r ? f0(r.burst)+" psi" : "\u2014", n:1 },
      { v: (d.reels || []).map(rl =>
          `<span class="reelopt${rl.ok ? "" : " bad"}" title="${esc(rl.label)} `
          + `· SP${rl.sp} HD${rl.hub} T${rl.t} · hub/OD ${f(rl.bendD,1)}D`
          + `${rl.ok ? "" : " — under the bend minimum, so this reel cannot be wound"}">`
          + `${esc(rl.label)} <b>${f0(rl.ft)} ft</b>`
          /* The footage is still shown when the bend rule fails, because the
             number is what says how close the reel is to usable - "no" alone
             hides that. The ratio next to it is why it is flagged. */
          + `${rl.ok ? "" : ` <i>${f(rl.bendD,1)}D</i>`}</span>`
        ).join("") || "—", raw:true },
      { v: status, raw:true },
      { v: r ? `<button data-std="${i}">Open</button>` : "", raw:true }
    ]});
  });
  const clean = shown.filter(d => d.clean).length;
  /* Options are fixed by the product table, so they never thin out as you
     filter - every pressure stays offered even if the chosen size lacks it,
     in which case the table simply comes back empty. */
  const uniq = k => [...new Set(STANDARD_ROWS.map(d => d[k]))]
    .sort((a, b) => String(a).localeCompare(String(b), undefined, { numeric:true }));
  const sel = (k, label, fmt) => `<select data-sfil="${k}" title="Filter by ${label}">`
    + `<option value="">${label}: all</option>`
    + uniq(k).map(v => `<option value="${esc(String(v))}"`
        + `${String(STD_FILTER[k]) === String(v) ? " selected" : ""}>${esc(fmt(v))}</option>`).join("")
    + `</select>`;
  const filters = `<span class="filters">`
    + sel("nom", "Size", v => v) + sel("psi", "MAOP", v => `${f0(v)} psi`)
    + sel("degF", "Temp", v => `${f0(v)} °F`)
    + `<button data-sclear${STD_FILTER.nom || STD_FILTER.psi || STD_FILTER.degF ? "" : " disabled"}`
    + ` title="Show every standard duty again">Clear filters</button>`
    + `</span>`;
  /* No card wrapper: this renders INSIDE the Designs card, next to the
     saved list, so another card would nest a panel in a panel. */
  return `
    <div class="savebar" style="margin:10px 0 8px">
      ${filters}
      <span class="ref">${shown.length === STANDARD_ROWS.length
          ? `${shown.length} duties` : `${shown.length} of ${STANDARD_ROWS.length} duties`}
        &middot; ${clean} configure cleanly &middot; ${shown.length-clean} need review</span>
      <button id="stdBuild">Rebuild</button>
      <button id="stdCSV">Export CSV</button>
    </div>
    ${shown.length ? tbl([{t:"MAOP",n:1},{t:"Temp",n:1},"X-braid",{t:"Pitch",n:1},{t:"Passes",n:1},
           "Longs",{t:"$/ft",n:1},{t:"Burst",n:1},"Reels &middot; feet per reel",
           "Status",""], rows)
      : `<p class="muted" style="margin:10px 0">No standard duty matches that combination.</p>`}
    <p class="ref" style="margin:10px 0 0">6&quot; nominal is matched to the 6.8 design pipe,
      whose liner ID is the 5.6 in on the table. The other four mappings were given.
      Reels: 2&quot; on 8 ft (SP96&middot;HD68&middot;T56) with a 12 ft
      (SP144&middot;HD108&middot;T80) option; 3&quot; and 4&quot; on 12 ft;
      5&quot; and 6&quot; on 14.5 ft only &mdash; foreign (SP174&middot;HD148&middot;T80)
      or domestic (SP174&middot;HD148&middot;T92). A reel reading <b>no</b> is under the
      bend minimum for that pipe.</p>
    <p class="ref" style="margin:6px 0 0">The <b>CGH</b> rows are not optimiser output. Pipe,
      braid, pitch, longs and reel are all fixed to the datasheet CGH approved, and opening one
      prints their own label instead of the SRTP legend. They run at 500&nbsp;psi and 150&nbsp;&deg;F
      &mdash; the row their materials come from, since their sheets&rsquo; 65&nbsp;&deg;C / 149&nbsp;&deg;F
      is not on our temperature ladder.</p>`;
}

function renderDesignsBox() {
  const body = document.getElementById("designsBody");
  const head = document.getElementById("designsToggle");
  const sum  = document.getElementById("designsSummary");
  if (!body || !head || !sum) return;
  body.hidden = !DESIGNS_OPEN;
  head.setAttribute("aria-expanded", String(DESIGNS_OPEN));
  const chev = head.querySelector(".chev");
  if (chev) chev.innerHTML = DESIGNS_OPEN ? "&#9662;" : "&#9656;";
  /* Expanded, the save bar below already says all of this, so the header
     stays quiet and only the collapsed line carries it. */
  if (DESIGNS_OPEN) { sum.innerHTML = ""; return; }
  const nameEl = document.getElementById("designName");
  const typed  = nameEl ? nameEl.value.trim() : "";
  const name   = CURRENT_DESIGN ? CURRENT_DESIGN.name : (typed || "Unsaved design");
  const bits   = [`<b>${esc(name)}</b>`];
  if (R) bits.push(`${esc(R.sizeKey)} · ${f0(R.psi)} psi · ${f0(R.degF)} °F`,
                   `${money(R.costPerFt)}/ft`);
  if (isDirty()) bits.push(`<span class="dirty">● unsaved</span>`);
  sum.innerHTML = bits.join(" · ");
}

document.addEventListener("click", e => {
  if (!e.target.closest("#designsToggle")) return;
  DESIGNS_OPEN = !DESIGNS_OPEN;
  try { localStorage.setItem(LS + "-designsopen", DESIGNS_OPEN ? "1" : "0"); } catch (err) {}
  renderDesignsBox();
});
document.addEventListener("keydown", e => {
  if (!e.target.closest("#designsToggle")) return;
  if (e.key !== "Enter" && e.key !== " ") return;
  e.preventDefault();
  e.target.closest("#designsToggle").click();
});

function renderDesignTab() {
  const saved = document.getElementById("savedPane");
  const std   = document.getElementById("standardPane");
  if (!saved || !std) return;
  saved.hidden = DESIGN_TAB !== "saved";
  std.hidden   = DESIGN_TAB !== "standard";
  for (const t of document.querySelectorAll("#designTabs button"))
    t.setAttribute("aria-selected", String(t.dataset.dtab === DESIGN_TAB));
  /* Built on first view, then cached - Rebuild is how it is refreshed. */
  if (DESIGN_TAB === "standard") std.innerHTML = standardHTML();
}

document.addEventListener("click", e => {
  const t = e.target.closest("#designTabs button[data-dtab]");
  if (!t) return;
  DESIGN_TAB = t.dataset.dtab;
  try { localStorage.setItem(LS + "-designtab", DESIGN_TAB); } catch (err) {}
  renderDesignTab();
});

function exportStandardCSV() {
  if (!STANDARD_ROWS) return;
  const out = visibleStandard().map(d => {
    const r = d.r;
    return [d.nom, d.design, d.tableID, d.psi, d.degF,
      r ? String(r.inputs.xbraid).replace(/ \(.*/, "") : "",
      r ? r.inputs.pitch : "", r ? r.inputs.passes : "",
      r ? String(r.inputs.longs).replace(/ \(.*/, "") : "", r ? r.inputs.longsQty : "",
      r ? r.costPerFt.toFixed(4) : "", r ? Math.round(r.burst) : "",
      (d.reels || []).map(rl => `${rl.label} SP${rl.sp}/HD${rl.hub}/T${rl.t}: `
        + (rl.ok ? rl.ft + " ft" : "under the bend minimum")).join(" | "),
      d.err ? "error" : !r ? "nothing configures" : !d.clean ? "short" : d.warnings.length ? "allowed" : "ok",
      d.err || (!d.clean ? d.blockers.join("; ") : d.warnings.join("; "))];
  });
  downloadCSV(`srtp-standard-designs-${new Date().toISOString().slice(0,10)}.csv`,
    toCSV(["Nominal","Design pipe","Table ID in","MAOP psi","Temp F","X-braid","Pitch in",
           "Passes","Longs","Longs qty","Cost $/ft","Burst psi","Reels","Status","Detail"], out));
}

document.addEventListener("click", e => {
  if (e.target.closest("#stdBuild")) {
    const host = document.getElementById("standardPane");
    if (host) host.innerHTML = `<p class="ref" style="margin:10px 0">Rebuilding…</p>`;
    setTimeout(() => { STANDARD_ROWS = null; if (host) host.innerHTML = standardHTML(); }, 20);
    return;
  }
  if (e.target.closest("#stdCSV")) { exportStandardCSV(); return; }
  const open = e.target.closest("[data-std]");
  if (open && STANDARD_ROWS) {
    const d = STANDARD_ROWS[+open.dataset.std];
    if (!d || !d.inputs) return;
    /* Loaded as a NEW design, not an edit of a saved one, so saving it cannot
       overwrite whatever was open before. */
    I = { ...DEFAULTS, ...d.inputs };
    CURRENT_DESIGN = null; BASELINE = null;
    document.getElementById("designName").value = d.cgh
      ? `CGH ${d.cgh.code}`
      : `${d.nom} ${d.psi}PSI ${d.degF}F standard`;
    document.getElementById("designNote").value = d.cgh
      ? `CGH ${d.cgh.code} \u2014 fixed to their approved datasheet, and it prints their label.`
      : `From the standard table \u2014 easiest to make (${d.passes} pass).`;
    recalc({ rebuild: true });
    markBaseline(); showDirty();
    if (PAGES) PAGES.setPage("designer");
    setStatus("Loaded the standard design. Save it to keep it.");
  }
});

/* =====================================================================
   display section
   ===================================================================== */
function renderDisplay() {
  const r = R;
  document.getElementById("hdkpi").innerHTML = [
    /* API nominal leads: it says WHICH pipe this is, before what it costs.
       Shown here as well as in the MDS header, not instead of it. */
    ["API nominal", f(r.apiNominal, 2) + " in"],
    ["Cost $/ft", money(r.costPerFt)],
    ["Sell $/ft", money(r.sellPerFt)],
    ["lb/ft", f3(r.weightPerFt)],
    ["Burst", f0(r.burstTotal)+" psi"],
    ["Reels", f0(r.nReels)]
  ].map(([k,v]) => `<div><em>${k}</em><b>${v}</b></div>`).join("");

  const pn = document.getElementById("prodName");
  pn.textContent = r.productName;
  pn.dataset.copy = r.productCode;          // the label that goes on the pipe
  pn.title = "Click to copy " + r.productCode;

  document.getElementById("headTiles").innerHTML = tiles([
    { k:"Cost ($/ft)",            v:money(r.costPerFt),  cls:"big", s:"Inputs!G5" },
    { k:"50% Target Price ($/ft)",v:money(r.targetPrice),           s:"Inputs!H5" },
    { k:"Target Price ($/m)",     v:money(r.targetPriceM),          s:"Inputs!H6" },
    { k:"Weight (lbs/ft)",        v:f3(r.weightPerFt),              s:"Inputs!G6" },
    { k:"ID (in)",                v:f(r.linerID),                   s:"Inputs!G7" },
    { k:"OD (in)",                v:f(r.jacketOD),                  s:"Inputs!G8" },
    { k:"Wall (in)",              v:f3(r.jacketThk),                s:"Inputs!G9" },
    { k:"RTP Specific Gravity",   v:f3(r.rtpSG),                    s:"Inputs!G10" },
    { k:`Sell @ ${pct(r.margin,0)} margin`, v:money(r.sellPerFt)+"/ft", s:money(r.sellPerM)+"/m" },
    { k:"Project price",          v:money(r.projectPrice,0),        s:f0(r.lengthFt)+" ft · cost "+money(r.projectCost,0) }
  ]);

  document.getElementById("dispTiles").innerHTML = tiles([
    { k:"Burst strength",            v:f0(r.burstTotal)+" psi", cls:r.burstTotal>=r.targetBurstR?"ok":"bad", s:"Inputs!E21" },
    { k:"Target burst design (.67 SF)", v:f0(r.targetBurstR)+" psi", s:"Inputs!A21" },
    { k:"SF added",                  v:f0(r.sfAdded)+" psi", cls:r.sfAdded>=0?"ok":"bad", s:"over the design target" },
    { k:"SF added %",                v:pct(r.sfAddedPct,1), cls:r.sfAddedPct>=0?"ok":"bad", s:"Inputs!AX8 &middot; of MAOP" },
    { k:"Min burst (API)",           v:f0(r.minBurst)+" psi", s:(r.xbraid||"").slice(0,2)==="KN"?"MAOP × 2.31":"MAOP × 2.00" },
    { k:"FAT min burst (no SF)",     v:f0(r.shortBurst)+" psi", s:"Inputs!B73" },
    { k:"Field hydrotest",           v:f0(r.hydroP)+" psi", s:"MAOP × "+f(r.hydroFactor,2) },
    { k:"Aramco +400",               v:f0(r.aramco400)+" psi", s:"Inputs!B74" },
    { k:"Braid angle",               v:f(r.braidAngle,2)+"°", s:"Inputs!C56" },
    { k:"Tensile strength",          v:f0(r.tensileStrength)+" lbs", s:"Inputs!G11" },
    { k:"Strain/weight ratio",       v:pct(r.strainRatio), cls:r.strainRatio<0.35?"ok":"bad", s:"target < 35%" },
    { k:"Coupling fibre load",       v:pct(r.fiberRatio), cls:r.fiberRatio<0.30?"ok":"bad", s:"target ≤ 30%" },
    { k:"Reel capacity",             v:f0(r.lenFinished)+" ft", s:f0(r.nReels)+" reel(s) · max "+f0(r.reelMax)+" ft" }
  ]);

  const vd = (txt, good) => ({ v:`<span class="${good?"ok":"bad"}">${esc(txt)}</span>`, raw:true });
  document.getElementById("checksTbl").innerHTML = tbl(["Check","Value","Verdict","Cell"], [
    ["Target Burst Design Pressure (.67 SF)", {v:f0(r.targetBurstR)+" psi",n:1},
      vd(r.burstTotal>=r.targetBurstR?"Met":"Short", r.burstTotal>=r.targetBurstR), {v:"A21",cls:"ref"}],
    ["Burst Strength achieved", {v:f0(r.burstTotal)+" psi",n:1}, {v:""}, {v:"E21",cls:"ref"}],
    ["SF added over target", {v:f0(r.sfAdded)+" psi",n:1},
      vd(r.sfAdded>=0?"Positive":"Negative", r.sfAdded>=0), {v:"A24",cls:"ref"}],
    ["Recommended min SF gap (11%)", {v:f0(r.recMinSF)+" psi",n:1}, {v:""}, {v:"F31",cls:"ref"}],
    ["Coupling Selection (fibre vs backer yield)", {v:pct(r.fiberRatio),n:1},
      vd(r.couplingVerdict, r.couplingVerdict==="Good"), {v:"C119",cls:"ref"}],
    ["Downhole Use (adds suspended weight)", {v:pct(r.dhRatio),n:1},
      vd(r.dhVerdict, r.dhVerdict==="Good"), {v:"C129",cls:"ref"}],
    ["Long Term Strain/Weight Ratio", {v:pct(r.strainRatio),n:1},
      vd(r.strainVerdict, r.strainRatio<0.35), {v:"G21",cls:"ref"}],
    ["Target Ratio (load on fibres / comp. yield)", {v:pct(r.fiberRatio),n:1},
      vd(r.fiberRatio<0.30?"≤30%":">30%", r.fiberRatio<0.30), {v:"B21",cls:"ref"}],
    ["Longs fitted vs max that fit", {v:`${f0(r.longsQty)} / ${f0(r.maxLongs)}`,n:1},
      vd(r.longsQty<=r.maxLongs?"Fits":"Over", r.longsQty<=r.maxLongs), {v:"G106",cls:"ref"}],
    ["Pitch vs minimum", {v:`${f(r.pitch)}" / ${f(r.minPitch)}"`,n:1},
      vd(r.pitch>=r.minPitch?"OK":"Too tight", r.pitch>=r.minPitch), {v:"F82",cls:"ref"}],
    [`Reel min bend ratio (≥${MIN_BEND_D}D)`, {v:f(r.minD,1)+"D",n:1},
      vd(r.minD>=MIN_BEND_D?"OK":"Too tight", r.minD>=MIN_BEND_D), {v:"G27",cls:"ref"}],
    ["Coupling pressure rating", {v:f0(r.couplingMaxP)+" psi",n:1},
      vd(r.psi<=r.couplingMaxP?"OK":"Exceeded", r.psi<=r.couplingMaxP), {v:"B12",cls:"ref"}]
  ]);

  /* Share of the $/ft, as a number and a bar. The table already listed every
     layer's cost; what it could not show at a glance was which layers the
     money actually goes to - usually reinforcement plus longs over half. */
  const share = c => {
    const q = r.costPerFt ? c / r.costPerFt : 0;
    return { v:`<span class="shr"><i style="width:${(q*100).toFixed(1)}%"></i></span>`
              + `<b>${(q*100).toFixed(1)}%</b>`, raw:true, cls:"shrcell" };
  };
  const L = (n,w,p,c) => [n, {v:f4(w),n:1}, {v:money(p,3),n:1}, {v:money(c,4),n:1},
                          share(c), {v:money(c*r.lengthFt,0),n:1}];
  document.getElementById("costTbl").innerHTML = tbl(
    ["Layer","lbs/ft","$/lb","$/ft",{t:"Share",n:1},{t:"Project $",n:1}], [
    {group:"Base tube — Inputs!A34:I38"},
    L(r.linerLabel, r.base[0].wt, r.base[0].price, r.base[0].cost),
    L(r.bondLabel, r.base[1].wt, r.base[1].price, r.base[1].cost),
    L(r.backerLabel, r.base[2].wt, r.base[2].price, r.base[2].cost),
    {group:"Reinforcement — Inputs!A47:I50"},
    L(r.longsName, r.longsWt, r.longsPrice, r.longsCost),
    L(r.xbraid + ` · ${r.passes} pass | ${f(r.pitch)} pitch`, r.xWt, r.xPrice, r.xCost),
    ...(r.is24T ? [L("24-Tensile · "+r.tBraid, r.tWt, r.tPrice, r.tCost)] : []),
    {group:"Jacket — Inputs!A41:I44"},
    L(r.jacketLabel, r.jacketWt, r.jacketPrice, r.jacketCost),
    L(r.colorLabel, r.colorWt, r.colorPrice, r.colorCost),
    {cls:"tot", cells:["Total", {v:f4(r.weightPerFt),n:1}, {v:"",n:1},
      {v:money(r.costPerFt,4),n:1}, {v:"100%",n:1}, {v:money(r.projectCost,0),n:1}]},
    {cls:"tot", cells:[`Sell @ ${pct(r.margin,0)} margin`, {v:"",n:1}, {v:"",n:1},
      {v:money(r.sellPerFt,4),n:1}, {v:"",n:1}, {v:money(r.projectPrice,0),n:1}]}
  ]);

  document.getElementById("warns").innerHTML = r.warnings.length
    ? r.warnings.map(w => `<li>${esc(w)}</li>`).join("")
    : `<li style="background:color-mix(in srgb,var(--ok) 12%,var(--card));border-color:color-mix(in srgb,var(--ok) 45%,var(--line));border-left-color:var(--ok)">All design checks pass.</li>`;
}

/* =====================================================================
   sheet renderers
   ===================================================================== */
const SHEETS = ["TDS","WO","Materials","Trace"];

function renderTabs() {
  document.getElementById("tabs").innerHTML = SHEETS.map(s =>
    `<button role="tab" data-tab="${esc(s)}" aria-selected="${s===TAB}">${esc(s)}</button>`).join("");
}

/* What is literally in the TDS scrap box while it is being typed in, so that
   redrawing the panel on each keystroke does not reformat "7" into "7.00"
   under the caret. Null means "show the stored value, formatted". */
let SCRAP_RAW = null;

/* Scrap as a fraction, from the inputs. Clamped: a typed 5 (meaning 5%) would
   otherwise buy six times the material. */
function scrapFrac() {
  const n = Number(I.scrapPct);
  return Number.isFinite(n) && n >= 0 && n < 1 ? n : 0.05;
}

/* The TDS tables, built once and used by both the tab and the printed sheet,
   so the paper cannot drift from the screen.

   Supplied length is what the customer gets; the floor has to run more than
   that to yield it, so the material quantities here are the manufactured
   length. Same rule as the Manufacturing Datasheet: manufactured =
   supplied x (1 + scrap), rounded up to the foot. The theoretical lbs/ft
   column is a property of the pipe and does not move. */
function tdsTables(r) {
  const scrap = scrapFrac();
  const mfgFt = Math.ceil(r.lengthFt * (1 + scrap));
  const mfgM  = mfgFt / 3.28;
  const h = tbl(null, [
    [{v:"Application",k:1},{v:r.app},{v:"SRTP Pipe Size",k:1},
     {v:`${r.sizeKey} (in) | ${f(r.jacketOD)} OD | ${f(r.linerID)} ID | ${f3(r.weightPerFt)} lbs/ft`,span:3}],
    [{v:"Design Pressure",k:1},{v:f0(r.psi)+" psi"},{v:"Design Temperature",k:1},
     {v:`${f0(r.degC)}°C | ${f0(r.degF)}°F`,span:3}],
    [{v:"Burst Pressure",k:1},{v:f0(r.targetBurstR)+" psi"},{v:`${f0(r.years)} Years of Service`,k:1},
     {v:`${r.sour} ${r.service.trim()} | ${r.h2s} | ${r.co2}`,span:3}],
    [{v:"Field HydroTest Pressure",k:1},{v:f0(r.hydroP)+" psi"},{v:"Length supplied",k:1},
     {v:`${f0(r.lengthFt)} ft | ${f0(r.lengthM)} m`,span:3}],
    /* The allowance itself is not stated on the sheet, only the length it
       produces — the same rule the Manufacturing Datasheet follows. The floor
       is told what to build, not what it was worked out from. */
    [{v:"Project",k:1},{v:r.client||"—"},{v:"Length to manufacture",k:1},
     {v:`${f0(mfgFt)} ft | ${f0(mfgM)} m`,span:3}]
  ]);
  const layer = (n, name, wt, price) => [
    {v:n,n:1}, name,{v:f4(wt)+" lbs/ft",n:1},
    {v:f0(Math.ceil(wt*mfgFt))+" lbs",n:1},{v:money(price,3),n:1}];
  const body = tbl(["#","Layer / Material",{t:"Theoretical",n:1},
                    {t:"Project Weight",n:1},{t:"Price ($/lb)",n:1}], [
    {group:"1 · Base"},
    layer(1, r.linerLabel, r.base[0].wt, r.base[0].price),
    layer("", r.bondLabel, r.base[1].wt, r.base[1].price),
    layer("", r.backerLabel, r.base[2].wt, r.base[2].price),
    {group:"2 · Longitudinal Reinforcement"},
    layer(2, r.longsName, r.longsWt, r.longsPrice),
    {group:"3 · Hoop Reinforcement"},
    layer(3, r.xbraid, r.xWt, r.xPrice),
    ...(r.is24T ? [{group:"3b · 24-Tensile"}, layer("", r.tBraid, r.tWt, r.tPrice)] : []),
    {group:"4 · Jacket"},
    layer(4, r.jacketLabel, r.jacketWt, r.jacketPrice),
    layer("", r.colorLabel, r.colorWt, r.colorPrice),
    {cls:"tot",cells:["","Total",{v:f4(r.weightPerFt)+" lbs/ft",n:1},
      {v:f0(Math.ceil(r.weightPerFt*mfgFt))+" lbs",n:1},{v:money(r.costPerFt)+"/ft",n:1}]}
  ]);
  /* The note states the length, not the allowance behind it. */
  const note = `<p class="ref">Project weights are for <b>${f0(mfgFt)} ft</b>, the length `
    + `built to yield the ${f0(r.lengthFt)} ft supplied, so they are what has to be bought, `
    + `not what ships. The lbs/ft and $/ft figures are per foot of pipe supplied.</p>`;
  return { h, body, note, scrap, mfgFt };
}

function sheetTDS(r) {
  const t = tdsTables(r);
  /* Scrap is typed as a percentage, the way the Manufacturing Datasheet asks
     for it, and stored as a fraction. It sits on this tab rather than in the
     input grid because it is the only thing on this sheet it changes. */
  const ctrl = `<div class="savebar noprint">
    <input id="tdsScrap" data-tdsk="scrapPct" type="number" step="0.5" min="0" max="99"
      value="${esc(SCRAP_RAW === null ? f(t.scrap*100,2) : SCRAP_RAW)}" style="width:76px;text-align:right"
      title="Expected scrap, added to the supplied length to give the length actually built">
    <span class="ref">% scrap &mdash; moves every project weight on this sheet.</span>
    <button id="tdsPrint" title="Print this sheet, or save it as a PDF">Print / PDF</button>
  </div>`;
  return `<h4>Technical Datasheet &mdash; TDS!B1:F16</h4>${ctrl}${t.h}`
    + `<div style="height:14px"></div>${t.body}${t.note}`;
}

/* The same tables on a letter sheet. It borrows the MDS document shell, which
   the print block already flattens to the page, and adds a header and a
   footer: a sheet that leaves the building has to say what design it is, who
   it is for and when it was printed. */
function tdsPrintHTML(r) {
  const t = tdsTables(r);
  const today = new Date().toISOString().slice(0, 10);
  const head = `<div class="mdshead">
    <div><h1>Technical Datasheet</h1>
      <p class="sub">Specialty RTP &middot; ${esc(r.app || "")} &middot; ${esc(r.sizeKey || "")} in</p></div>
    <table class="meta"><tbody>
      <tr><th>Project</th><td>${esc(r.client || "—")}</td></tr>
      <tr><th>Printed</th><td>${esc(today)}</td></tr>
      <tr><th>Build</th><td>${esc(BUILD)}</td></tr>
    </tbody></table>
  </div>
  <h2 class="prod">${esc(r.productName || "")}</h2>`;
  /* No signature blocks: this sheet is derived from the design and is not
     signed for, so a prepared-by / checked-by line would imply a control it
     does not have. The Manufacturing Datasheet is the signed document. */
  const foot = `<div class="mdsfoot">
    <div class="ref">Derived from the design inputs. Not a controlled document &mdash;
      the Manufacturing Datasheet is.</div>
  </div>`;
  return `<div class="mdsdoc tdsdoc">${head}${t.h}`
    + `<div style="height:12px"></div>${t.body}${t.note}${foot}</div>`;
}

/* Printing swaps the app out for the rendered sheet, prints, and puts it
   back. The container is emptied afterwards so a stale sheet can never be
   printed by a later Ctrl+P. */
function printTDS() {
  if (!R) return;
  const host = document.getElementById("printdoc");
  if (!host) return;
  host.innerHTML = tdsPrintHTML(R);
  document.body.classList.add("printing");
  const done = () => {
    document.body.classList.remove("printing");
    host.innerHTML = "";
    window.removeEventListener("afterprint", done);
  };
  window.addEventListener("afterprint", done);
  window.print();
  /* Chrome returns from print() only once the dialog closes, but Safari does
     not, so the listener above is the real cleanup and this is the backstop. */
  setTimeout(done, 1000);
}

function mdsBlock(r, fatBurst, reelHub, cellRef) {
  const geo = tbl(["#","Layer",{t:"Weight",n:1},"Oval.",{t:"Thick.",n:1},"Tol.",{t:"ID",n:1},"Tol.",{t:"OD",n:1},"Tol."], [
    {group:"1 · Base Tube"},
    [{v:1,n:1},"Base Tube",{v:"",n:1},"0-5%",{v:f3(r.specWT),n:1},'±0.01"',
     {v:f3(r.linerID),n:1},'±0.01"',{v:f3(r.baseOD),n:1},"Tgt."],
    [{v:"",n:1}, r.base[0].name,{v:f(r.base[0].wt*r.lengthFt,1)+" lbs",n:1},"",
     {v:f3(r.skinThk),n:1},"",{v:f3(r.base[0].id),n:1},"",{v:f3(r.base[0].od),n:1},""],
    [{v:"",n:1}, r.base[1].name,{v:f(r.base[1].wt*r.lengthFt,1)+" lbs",n:1},"",
     {v:f3(r.bondThk),n:1},"",{v:f3(r.base[1].id),n:1},"",{v:f3(r.base[1].od),n:1},""],
    [{v:"",n:1}, r.base[2].name,{v:f(r.base[2].wt*r.lengthFt,1)+" lbs",n:1},"",
     {v:f3(r.backerThk),n:1},"",{v:f3(r.base[2].id),n:1},"",{v:f3(r.baseOD),n:1},""]
  ]);
  const kg = x => `${f(x,2)} (${f(x/2.2,3)})`;
  const br = tbl(["#","Layer",{t:"Nb",n:1},{t:"lbs (kg)",n:1},{t:"Pitch",n:1},"Tol.",{t:"OD",n:1},"Tol."], [
    {group:"2 · Braid"},
    [{v:2,n:1}, r.longsName,{v:f0(r.longsQty),n:1},{v:kg(r.longsWtRaw*r.lengthFt),n:1},
     {v:"",n:1},"",{v:"",n:1},""],
    [{v:"",n:1}, r.xbraid,{v:"Pass 1",n:1},{v:kg(r.xWtPerPass*r.lengthFt),n:1},
     {v:f(r.pitch),n:1},"±0.040in",{v:f3(r.A57),n:1},"Tgt."],
    ...(r.passes>=2?[[{v:"",n:1}, r.xbraid,{v:"Pass 2",n:1},{v:kg(r.xWtPerPass*r.lengthFt),n:1},
     {v:f(r.pitch2),n:1},"±0.040in",{v:f3(r.A58),n:1},"Tgt."]]:[]),
    ...(r.passes>=3?[[{v:"",n:1}, r.xbraid,{v:"Pass 3",n:1},{v:kg(r.xWtPerPass*r.lengthFt),n:1},
     {v:f(r.pitch3),n:1},"±0.040in",{v:f3(r.A59),n:1},"Tgt."]]:[]),
    ...(r.is24T?[[{v:"",n:1},"24-Tensile · "+esc(r.tBraid),{v:f0(24),n:1},
     {v:kg(r.tWt*r.lengthFt),n:1},{v:f(r.tPitch),n:1},"±0.040in",{v:"",n:1},""]]:[])
  ]);
  const cv = tbl(["#","Layer",{t:"Weight",n:1},{t:"Min Thick.",n:1},{t:"Thick.",n:1},"Tol.",{t:"OD",n:1},"Tol."], [
    {group:"3 · Cover"},
    [{v:3,n:1}, r.jacketLabel,{v:f(r.jacketWt*r.lengthFt,1)+" lbs",n:1},{v:"≥0.07",n:1},
     {v:f4(r.jacketThk),n:1},'±0.01"',{v:f3(r.jacketOD),n:1},'±0.01"'],
    [{v:"",n:1}, r.colorLabel,{v:f(r.colorWt*r.lengthFt,1)+" lbs",n:1},{v:"",n:1},
     {v:"",n:1},"",{v:"",n:1},""]
  ]);
  const minD = r.jacketOD ? reelHub / r.jacketOD : 0;
  const reel = tbl(["#","Reel",{t:"Min D",n:1},"SP",{t:"",n:1},"HD",{t:"",n:1},"T",{t:"",n:1}], [
    [{v:4,n:1},"Reel",{v:f(minD,2),n:1},"SP",{v:f0(r.reelSP),n:1},"HD",{v:f0(reelHub),n:1},"T",{v:f0(r.reelT),n:1}]
  ]);
  const lens = tbl(["Stage","Target length per spool",{t:"ft",n:1},{t:"m",n:1}], [
    ["Base","Target Length of Base per Spool",{v:f0(r.lenBase),n:1},{v:f0(r.lenBase/3.28),n:1}],
    ["Braid","Target Length of Braid per Spool",{v:f0(r.lenBraid),n:1},{v:f0(r.lenBraid/3.28),n:1}],
    ["Cover","Target Length of Finished Product per Spool",{v:f0(r.lenFinished),n:1},{v:f0(r.lenFinished/3.28),n:1}],
    ["","Max reel (ignoring order length)",{v:f0(r.reelMax),n:1},{v:f0(r.reelMax/3.28),n:1}],
    ["","Pipe weight per foot",{v:f3(r.weightPerFt)+" lbs/ft",n:1},{v:"",n:1}],
    {cls:"tot",cells:["","Total spool weight with finished product",{v:f0(r.reelWeight)+" lbs",n:1},
      {v:f0(r.reelWeight/2.2)+" kg",n:1}]},
    {cls:"tot",cells:["","Reels required for the order",{v:f0(r.nReels),n:1},{v:"",n:1}]}
  ]);
  const prnt = tbl(["#","Print — for downhole or LPG, no API logo"], [
    [{v:5,n:1},{v:`<span class="cell">${esc(r.printLine1)}</span>`,raw:true}],
    [{v:"",n:1},{v:`<span class="cell">${esc(r.printLine2)}</span>`,raw:true}],
    [{v:"",n:1},{v:`<span class="cell">${esc(r.printLine3)}</span>`,raw:true}],
    [{v:"",n:1},{v:'<span class="muted">Date code is Year Month Day Hour — 2022010910 — "01" location code Stafford, TX. '
      +'Print increments: length 3 feet, minimum 1/4" print height.</span>',raw:true}]
  ]);
  const head = tbl(null, [
    [{v:"Application",k:1},{v:r.app},{v:"API Nominal Size",k:1},{v:f(r.apiNominal,2)+" in"}],
    [{v:"SRTP Pipe Size",k:1},{v:f0(r.mdsSize)+" in"},{v:"Design Temperature",k:1},{v:f0(r.degC)+"°C / "+f0(r.degF)+"°F"}],
    [{v:"Design Pressure",k:1},{v:f0(r.psi)+" psi / "+f(r.psi/14.5,1)+" bars"},{v:"Service",k:1},{v:r.sour}],
    [{v:"FAT Min Burst Pressure",k:1},{v:f0(fatBurst)+" psi / "+f(fatBurst/14.5,1)+" bars"},
     {v:"Project Length",k:1},{v:f0(r.lengthFt)+" ft ("+f0(r.lengthM)+" m)"}]
  ]);
  return `${head}<div class="two" style="margin-top:14px">
    <div>${geo}<div style="height:12px"></div>${br}</div>
    <div>${cv}<div style="height:12px"></div>${reel}<div style="height:12px"></div>${lens}</div>
  </div><div style="height:14px"></div>${prnt}
  <p class="ref">FAT min burst on this sheet reads <b>${cellRef}</b>.</p>`;
}

function sheetMDS(r)  { return `<h4>Manufacturing Datasheet &mdash; MDS (FAT burst = API minimum)</h4>`
  + mdsBlock(r, r.minBurst, r.reelHub, "Inputs!E27 — MAOP × "+((r.xbraid||"").slice(0,2)==="KN"?"2.31":"2.00")); }
function sheetMDS1(r) { return `<h4>Manufacturing Datasheet &mdash; MDS1 (FAT burst = short-term stress-rupture burst)</h4>`
  + mdsBlock(r, r.shortBurst, r.reelHub, "Inputs!B73 — short-term burst with no safety factor"); }

function sheetMDS2(r) {
  const head = tbl(null, [
    [{v:"Application",k:1},{v:r.app},{v:"SRTP Pipe Size",k:1},
     {v:`${r.sizeKey} (in) | ${f(r.jacketOD)} OD | ${f(r.linerID)} ID | ${f3(r.weightPerFt)} lbs/ft`,span:2}],
    [{v:"Design Pressure",k:1},{v:f0(r.psi)+" psi"},{v:"API Nominal Size",k:1},{v:f(r.apiNominal,2)+" in",span:2}],
    [{v:"Burst Pressure",k:1},{v:f0(r.targetBurstR)+" psi"},{v:"Design Temperature",k:1},
     {v:f0(r.degC)+"°C | "+f0(r.degF)+"°F",span:2}],
    [{v:"Field HydroTest Pressure",k:1},{v:f0(r.hydroP)+" psi"},{v:`${f0(r.years)} Years of Service`,k:1},
     {v:`${r.sour} ${r.service.trim()} | ${r.h2s} | ${r.co2}`,span:2}],
    [{v:"Project",k:1},{v:r.client||"—"},{v:"Length",k:1},
     {v:`${f0(r.lengthFt)} ft | ${f0(r.lengthM)} m`,span:2}]
  ]);
  const base = tbl(["#","Base | Ovality 0-5%",{t:"Wall (in)",n:1},{t:"OD (in) ±0.01",n:1},
                    {t:"ID (in) ±0.01",n:1},{t:"lbs/ft",n:1},{t:"Planned lbs",n:1}], [
    [{v:1,n:1},esc(r.base[0].name)+" | ≥0.025",{v:f3(r.skinThk),n:1},{v:f3(r.base[0].od),n:1},
     {v:f3(r.base[0].id),n:1},{v:f4(r.base[0].wt),n:1},{v:f0(Math.ceil(r.base[0].wt*r.lengthFt)),n:1}],
    [{v:"",n:1}, r.base[1].name,{v:f3(r.bondThk),n:1},{v:f3(r.base[1].od),n:1},
     {v:f3(r.base[1].id),n:1},{v:f4(r.base[1].wt),n:1},{v:f0(Math.ceil(r.base[1].wt*r.lengthFt)),n:1}],
    [{v:"",n:1}, r.base[2].name,{v:f3(r.backerThk),n:1},{v:f3(r.base[2].od),n:1},
     {v:f3(r.base[2].id),n:1},{v:f4(r.base[2].wt),n:1},{v:f0(Math.ceil(r.base[2].wt*r.lengthFt)),n:1}],
    {cls:"tot",cells:[{v:"",n:1},"Base total",{v:f3(r.specWT),n:1},{v:f3(r.baseOD),n:1},{v:"",n:1},
      {v:f4(r.baseWt),n:1},{v:f0(Math.ceil(r.baseWt*r.lengthFt)),n:1}]}
  ]);
  const rows = [[{v:2,n:1}, r.longsName,{v:f0(r.longsQty),n:1},{v:"",n:1},{v:"",n:1},
                 {v:f4(r.longsWt),n:1},{v:f0(Math.ceil(r.longsWt*r.lengthFt)),n:1}],
                [{v:"",n:1}, r.xbraid,{v:"Pass #1",n:1},{v:f(r.pitch),n:1},{v:f3(r.A56),n:1},
                 {v:f4(r.xWt),n:1},{v:f0(Math.ceil(r.xWt*r.lengthFt)),n:1}]];
  if (r.passes>=2) rows.push([{v:"",n:1}, r.xbraid,{v:"Pass #2",n:1},{v:f(r.pitch2),n:1},{v:f3(r.A57),n:1},{v:"",n:1},{v:"",n:1}]);
  if (r.passes>=3) rows.push([{v:"",n:1}, r.xbraid,{v:"Pass #3",n:1},{v:f(r.pitch3),n:1},{v:f3(r.A58),n:1},{v:"",n:1},{v:"",n:1}]);
  const braid = tbl(["#","Braid",{t:"Number / Pass",n:1},{t:"Pitch (in) ±0.01",n:1},
                     {t:"OD (in) ±0.01",n:1},{t:"lbs/ft",n:1},{t:"Planned lbs",n:1}], rows);
  const cover = tbl(["#","Cover",{t:"Wall (in)",n:1},{t:"OD (in) ±0.01",n:1},{t:"ID (in) ±0.01",n:1},
                     {t:"lbs/ft",n:1},{t:"Planned lbs",n:1}], [
    [{v:3,n:1}, r.jacketLabel,{v:f4(r.jacketThk),n:1},{v:f3(r.jacketOD),n:1},{v:f3(r.jacketID),n:1},
     {v:f4(r.jacketWt),n:1},{v:f0(Math.ceil(r.jacketWt*r.lengthFt)),n:1}],
    [{v:"",n:1}, r.colorLabel,{v:"",n:1},{v:"",n:1},{v:"",n:1},
     {v:f4(r.colorWt),n:1},{v:f0(Math.ceil(r.colorWt*r.lengthFt)),n:1}],
    {cls:"tot",cells:[{v:"",n:1},"Finished product",{v:"",n:1},{v:f3(r.jacketOD),n:1},{v:f3(r.linerID),n:1},
      {v:f3(r.weightPerFt),n:1},{v:f0(Math.ceil(r.weightPerFt*r.lengthFt)),n:1}]}
  ]);
  return `<h4>Manufacturing Datasheet &mdash; MDS (2), formatted layout</h4>${head}
    <div style="height:14px"></div>${base}<div style="height:12px"></div>${braid}
    <div style="height:12px"></div>${cover}
    <p class="ref">The original MDS (2) pulls base-tube IDs from a broken external link
      <span class="cell">'[2]New Design'!E35:E37</span>, which froze them at a 6" design. They are computed
      from the live base-tube stack here.</p>`;
}

/* ---------------------------------------------------------------------
   Construction artwork.

   The render is SRTP's own, carrying both constructions: the multilayer
   pipe on top and the liner-only build underneath. Which one a design is
   comes straight out of the engine - it always reports three base walls,
   and a liner-only pipe reports the SAME material three times, so one
   distinct base material means single layer.

   The callouts and the print on the jacket are drawn over the artwork
   rather than taken from it, so they say what THIS pipe is made of. The
   boxes are painted in the artwork's own fill, sampled off the file at
   rgb(241,244,246) and flat to within two levels, so a redrawn callout
   is not a patch sitting on top of one - it is the same box.

   Geometry below is measured from the file, not guessed: callout boxes by
   scanning rows for that fill, the print blocks by finding the two long
   rules on the jacket.
   --------------------------------------------------------------------- */
const ART = {
  src: "assets/rtp-layers-2up.webp", W: 1774, H: 887, fill: "#f1f4f6",
  multi: { y: 0, h: 468,
    callouts: [ { k:"liner", x:61, y:13, w:302, max:110 },
                { k:"bond", x:421, y:13, w:253, max:157 },
                { k:"backer", x:712, y:13, w:232, max:129 },
                { k:"braid", x:1007, y:13, w:282, max:111 },
                { k:"jacket", x:1431, y:13, w:290, max:133 } ],
    print: { x:1315, y:243, w:392, h:86 } },
  single: { y: 508, h: 379,
    callouts: [ { k:"liner", x:260, y:548, w:310, max:126 },
                { k:"braid", x:834, y:536, w:307, max:88 },
                { k:"jacket", x:1396, y:524, w:340, max:110 } ],
    print: { x:1339, y:712, w:349, h:80 } }
};
/* The artwork's own copy, kept so a redrawn callout reads as the original. */
const ART_BLURB = {
  liner:  "Provides a smooth, non-corrosive flow path and primary chemical resistance.",
  bond:   "Chemically bonds the liner to the backer to ensure layer integrity.",
  backer: "Provides hoop strength and gives collapse resistance for reinforcement layers.",
  braid:  "Provides hoop strength and gives collapse resistance.",
  jacket: "Protects against abrasion, UV, and external damage. Provides essential outer protection."
};

/* Greedy wrap in image units. ~0.53em per character at this weight. */
function artWrap(text, widthPx, fontPx) {
  const max = Math.max(8, Math.floor(widthPx / (fontPx * 0.53)));
  const out = []; let line = "";
  for (const word of String(text).split(/\s+/)) {
    if (!line) { line = word; continue; }
    if ((line + " " + word).length <= max) line += " " + word; else { out.push(line); line = word; }
  }
  if (line) out.push(line);
  return out;
}

function pipeFigure(r) {
  if (!(r.jacketOD > 0)) return { svg:"", legend:[] };

  /* One distinct base material means the liner-only build. */
  const baseWalls = r.base.filter(L => L.thk > 0);
  const distinct = [...new Set(baseWalls.map(L => matLabel(L.name)))];
  const single = distinct.length <= 1;
  const P = single ? ART.single : ART.multi;

  const braidName = (r.xbraid || "").replace(/ \(.*/, "");
  /* Lotader and Admer are the bond grade and Technora/Twaron the braid, but
     neither is what a customer is being told here - the layer is a bond
     layer and the reinforcement is aramid either way. The grades stay on the
     key, the MDS and the quote. */
  const NAME = { liner: matLabel(r.liner), bond: "Bond Layer",
                 backer: matLabel(r.backer), braid: "Aramid Reinforcement",
                 jacket: matLabel(r.jacket) };

  const HEAD = 23, PADX = 12, PADY = 8;
  const callouts = P.callouts.map(cz => {
    let body = 18, lines, h;
    for (;; body -= 1) {
      lines = artWrap(ART_BLURB[cz.k], cz.w - PADX * 2, body);
      h = PADY * 2 + HEAD + 5 + lines.length * (body + 4);
      if (h <= cz.max || body <= 11) break;
    }
    const lead = body + 4, tx = cz.x + PADX;
    return `<rect x="${cz.x}" y="${cz.y}" width="${cz.w}" height="${h}" rx="7"
              fill="${ART.fill}"/>
            <text x="${tx}" y="${cz.y + PADY + HEAD - 4}" class="ah">${esc(NAME[cz.k] || "")}</text>`
         + lines.map((ln, n) =>
             `<text x="${tx}" y="${cz.y + PADY + HEAD + 5 + lead * n + body - 4}"
                class="ab" style="font-size:${body}px">${esc(ln)}</text>`).join("");
  }).join("");

  /* The print on the jacket, between the artwork's two rules. */
  const pr = P.print, pl = [r.printLine1, r.productCode, r.printLine2];
  const plFont = Math.min(21, (pr.w - 18) / (Math.max(...pl.map(t => t.length)) * 0.63));
  const print = `<rect x="${pr.x}" y="${pr.y}" width="${pr.w}" height="${pr.h}" fill="#ffffff"/>`
    + pl.map((t, n) => `<text x="${pr.x + pr.w / 2}" y="${pr.y + pr.h / 2 + (n - 1) * (plFont + 6)
        + plFont * 0.36}" text-anchor="middle" class="${n === 1 ? "apb" : "ap"}"
        style="font-size:${plFont.toFixed(1)}px">${esc(t)}</text>`).join("");

  const svg = `<svg class="pipefig" viewBox="0 ${P.y} ${ART.W} ${P.h}" role="img"
      aria-label="Construction of ${esc(r.productCode)}">
    <style>
      .ah{font:700 ${HEAD}px var(--sans,sans-serif);fill:#14365f}
      .ab{font:400 16px var(--sans,sans-serif);fill:#2d3a47}
      .ap{font:400 20px var(--mono,monospace);fill:#1a1a1a}
      .apb{font:700 20px var(--mono,monospace);fill:#1a1a1a}
    </style>
    <image href="${ART.src}" x="0" y="0" width="${ART.W}" height="${ART.H}"/>
    ${callouts}${print}
  </svg>`;

  /* The key carries the walls, which the artwork cannot show. */
  const legend = [];
  let n = 0;
  const push = (name, thk, note) => legend.push({ n: ++n, name, note, wall: f3(thk) });
  if (single) push(matLabel(r.liner), baseWalls.reduce((t, L) => t + L.thk, 0));
  else for (const L of baseWalls) push(matLabel(L.name), L.thk);
  push(braidName, (r.jacketID - (baseWalls.length ? baseWalls[baseWalls.length-1].od : r.linerID)) / 2,
       "reinforcement");
  push(matLabel(r.jacket), r.jacketThk);
  return { svg, legend, single };
}

/* The CDS can be built for any saved design, not only whatever the Designer
   happens to hold: a customer sheet is usually wanted for something saved
   earlier. null means "follow the Designer". Nothing on this page is priced,
   so the design's own price book does not matter here. */
let CDS_VIEW = null;
let DESIGN_OPTS = [];

/* The CDS is its own page rather than a strip entry, and it is the sheet
   that goes to a CUSTOMER. So construction leads at full width, and the
   workbook cell references that mark every other panel are left off - they
   mean nothing outside the office. The fittings lookup stays internal; only
   the insert ID it produces appears here. */
export function cdsHTML() {
  const r = CDS_VIEW ? CDS_VIEW.r : R;
  if (!r) return `<p class="ref">Open or build a design on the Designer first.</p>`;

  const picker = `<div class="savebar noprint">
      <select id="cdsPick" style="flex:1 1 280px">
        <option value="">&mdash; the design open on the Designer &mdash;</option>
        ${DESIGN_OPTS.map(d => `<option value="${esc(d.id)}"${
          CDS_VIEW && CDS_VIEW.id === d.id ? " selected" : ""}>${esc(d.name)}${
          d.client ? " · " + esc(d.client) : ""}</option>`).join("")}
      </select>
      <span class="ref">${CDS_VIEW
        ? "Showing <b>" + esc(CDS_VIEW.name) + "</b>"
        : "Following the Designer"}</span>
    </div>`;

  const head = tbl(null, [
    [{v:"Application",k:1},{v:r.app},{v:"Pipe Size",k:1},{v:f0(r.mdsSize)+" in"}],
    [{v:"Design Pressure",k:1},{v:f0(r.psi)+" psi / "+f(r.psi/14.5,1)+" bars"},
     {v:"Design Temperature",k:1},{v:f0(r.degC)+"°C (-30°C) / "+f0(r.degF)+"°F (-22°F)"}],
    [{v:"FAT Burst Pressure",k:1},{v:f0(r.minBurst)+" psi"},{v:"Service, yrs",k:1},{v:f0(r.years)}],
    [{v:"Hydro factor",k:1},{v:f(r.hydroFactor,2)+" × design = "+f0(r.hydroP)+" psi"},
     {v:"Standard",k:1},{v:"API 15S-0020"}]
  ]);

  const cons = tbl(["#","Construction"], [
    [{v:1,n:1},"Base — "+esc((r.liner||"").trim().slice(0,5))+" / "+esc((r.backer||"").trim().slice(0,5))],
    [{v:2,n:1},"Longitudinal Reinforcement — "+((r.longsName||"").slice(0,2)==="KN"?"Para-aramid Fibers":"Copolyamide Fibers")],
    [{v:3,n:1},"Hoop Reinforcement — "+((r.xbraid||"").slice(0,2)==="KN"?"Para-aramid Fibers":"Copolyamide Fibers")],
    [{v:4,n:1},"Jacket — "+esc((r.jacket||"").trim().slice(0,5))]
  ]);

  /* Coupling OD and insert ID come from the fittings table by nominal pipe
     size (CDS!L6:N23). The live sheet's CDS!E26 returns #N/A because it looks
     the ID up by JACKET OD against a nominal-size column - the two never
     match. Reading it by size is what the sheet meant to do, and it agrees
     with the coupling selection on every tabulated size. */
  const par = tbl(["Parameter",{t:"US Unit",n:1},"",{t:"SI Unit",n:1},""], [
    ["Pipe (Nominal Size)",{v:f(r.apiNominal,2),n:1},"in",{v:f(r.apiNominal*25.4,1),n:1},"mm"],
    ["Outer Diameter",{v:f3(r.jacketOD),n:1},"in",{v:f(r.jacketOD*25.4,2),n:1},"mm"],
    ["Internal Diameter",{v:f3(r.linerID),n:1},"in",{v:f(r.linerID*25.4,2),n:1},"mm"],
    ["Weight Empty",{v:f3(r.weightPerFt),n:1},"lbs/ft",{v:f4((r.weightPerFt/2.2)/3.28),n:1},"kg/m"],
    ["Min Bend Radius (operational)",{v:f4(r.minBendFt),n:1},"ft",{v:f4(r.minBendFt/3.28),n:1},"m"],
    ["Flow Coefficient (relative roughness)",{v:"0.00005",n:1},"",{v:"0.00005",n:1},""],
    ["Max Installed Tension Load",{v:f0(r.maxTension),n:1},"lbs",{v:f0(r.maxTension/2.2),n:1},"kg"],
    {group:"Fittings"},
    ["Coupling (selected)",{v:esc(r.couplingName),n:1,span:4}],
    ["Coupling OD (post swage)",
      {v:r.fitOD==null?"—":f3(r.fitOD),n:1},"in",
      {v:r.fitOD==null?"—":f(r.fitOD*25.4,2),n:1},"mm"],
    ["Coupling insert ID",
      {v:r.fitID==null?"—":f3(r.fitID),n:1},"in",
      {v:r.fitID==null?"—":f(r.fitID*25.4,2),n:1},"mm"],
    ["Stem length in ferrule",{v:f3(r.stemLen),n:1},"in",{v:f(r.stemLen*25.4,2),n:1},"mm"],
    ["Ribs / max pressure",{v:f0(r.couplingRibs),n:1},"ribs",{v:f0(r.couplingMaxP),n:1},"psi"]
  ]);

  /* The artwork is generic; naming this design's own layers under it is what
     ties it to the sheet. onerror drops the figure cleanly if the file is
     missing rather than leaving a broken image on a customer document. */
  const F = pipeFigure(r);
  const fig = `<figure class="layerfig">${F.svg}
      <ol class="figkey">${F.legend.map(L =>
        `<li><i><b>${esc(L.name)}</b>${L.note ? " " + esc(L.note) : ""}</i>`
        + `<span>${L.wall}&Prime;</span></li>`).join("")}</ol>
      <div class="figprint"><span>${esc(r.printLine1)}</span>
        <b data-copy="${esc(r.productCode)}" title="Click to copy"
          >${esc(r.productCode)}</b><span>${esc(r.printLine2)}</span></div>
      <figcaption>Drawn from this design. Walls are to scale except that a band
        too thin to show is opened up to stay visible &mdash; each carries its true
        wall in the key.</figcaption>
    </figure>`;

  const card = (title, body, sub) =>
    `<div class="card" style="margin-bottom:16px"><h3>${title}${
      sub?` <small>${sub}</small>`:""}</h3><div class="pad">${body}</div></div>`;

  return picker
       + `<div class="sheetwrap"><article class="cdsdoc">`
       + card("Construction", fig + cons)
       + `<div class="two">
            <div>${card("Duty &amp; standard", head)}</div>
            <div>${card("Parameters", par)}</div>
          </div>`
       + `</article></div>`;
}

function sheetWO(r) {
  return `<h4>Work Order &mdash; WO!A2:I18</h4>` + tbl(null, [
    {group:"Order detail"},
    [{v:"Client",k:1},{v:r.client||"—"},{v:"SRTP Size",k:1},{v:r.sizeKey+" in"}],
    [{v:"Project #",k:1},{v:"R&D"},{v:"Project Length",k:1},{v:f0(r.lengthFt)+" ft ("+f0(r.lengthM)+" m)"}],
    [{v:"SO #",k:1},{v:"—"},{v:"Product",k:1},{v:r.productName}],
    {group:"Application details"},
    [{v:"Application",k:1},{v:r.app},{v:"Design Pressure",k:1},{v:f0(r.psi)+" psi ("+f0(r.psi/14.5)+" bars)"}],
    [{v:"SRTP Size (MDS)",k:1},{v:f0(r.mdsSize)+" in"},{v:"Design Temperature",k:1},
     {v:f0(r.degC)+"°C ("+f0(r.degC*9/5+32)+"°F)"}],
    [{v:"Service",k:1},{v:r.sour+" "+r.service.trim()},{v:"Coupling",k:1},{v:r.couplingName||"—"}],
    {group:"Reel details"},
    [{v:"Reel Size",k:1},{v:`SP ${f0(r.reelSP)} · HD ${f0(r.reelHub)} · T ${f0(r.reelT)}`},
     {v:"Min bend",k:1},{v:f(r.minD,1)+"D"}],
    [{v:"Length Per Reel",k:1},{v:f0(r.lenBraid)+" ft"},{v:"Number of Reels",k:1},{v:f0(r.nReels)}],
    [{v:"Weight per reel",k:1},{v:f0(r.reelWeight)+" lbs ("+f0(r.reelWeight/2.2)+" kg)"},
     {v:"Total order weight",k:1},{v:f0(r.projectWeight)+" lbs"}],
    {group:"Commercial"},
    [{v:"Cost",k:1},{v:money(r.costPerFt)+"/ft · "+money(r.projectCost,0)+" total"},
     {v:"Price @ "+pct(r.margin,0),k:1},{v:money(r.sellPerFt)+"/ft · "+money(r.projectPrice,0)+" total"}]
  ]);
}

function sheetMaterials(r) {
  // Prices come from the loaded price book, not from the source.
  const PP = (PRICES.polymer || {}), PB = (PRICES.braid || {});
  const live = tbl(["Material",{t:"SG",n:1},{t:"$/lb",n:1},{t:"Comp. yield (psi)",n:1},
                    "Acronym","Alt. designation","In this design"],
    Object.keys(MATERIALS).map(k => {
      const m = MATERIALS[k];
      const used = [matKey(r.liner),matKey(r.bond),matKey(r.backer),matKey(r.jacket),matKey(r.colorMB)].includes(k);
      const p = PP[k];
      return { cls: used ? "tot" : "", cells:[
        k, {v:f(m.sg),n:1},
        {v: p === undefined ? '<span class="bad">no price</span>' : money(p,3), n:1, raw: p === undefined},
        {v:m.comp?f0(m.comp):"—",n:1}, m.acr||"—", m.alt||"—",
        {v:used?'<span class="ok">● used</span>':"",raw:true}]};
    }));
  const br = tbl(["Braid","Type",{t:"lbs/ft per end",n:1},{t:"Width (in)",n:1},
                  {t:"Strength (lbs)",n:1},{t:"$/lb",n:1},{t:"OD (in)",n:1},"In this design"],
    Object.keys(BRAID).map(k => {
      const b = BRAID[k], p = PB[k];
      const used = [r.xbraid,r.longsName,(r.is24T?r.tBraid:null)].includes(k);
      return { cls: used ? "tot":"", cells:[k, b.type, {v:f(b.wt,5),n:1}, {v:f(b.w),n:1},
        {v:f0(b.str),n:1},
        {v: p === undefined ? '<span class="bad">no price</span>' : money(p), n:1, raw: p === undefined},
        {v:f4(b.od),n:1},
        {v:used?'<span class="ok">● used</span>':"",raw:true}]};
    }));
  const cp = tbl(["Coupling",{t:"Insert",n:1},{t:"Stem (in)",n:1},{t:"Ribs",n:1},
                  {t:"OD post swage",n:1},{t:"Insert ID",n:1},{t:"Max psi",n:1},"In this design"],
    Object.keys(COUPLING_BY_NAME).map(k => {
      const c = COUPLING_BY_NAME[k], used = k === r.couplingName;
      return { cls: used ? "tot":"", cells:[k, {v:f(c.insert),n:1}, {v:f3(c.stem),n:1}, {v:f0(c.ribs),n:1},
        {v:f3(c.odPost),n:1}, {v:f3(c.idIns),n:1}, {v:f0(c.maxP),n:1},
        {v:used?'<span class="ok">● selected</span>':"",raw:true}]};
    }));
  const sup = tbl(["Material","Supplier","Underlying product","To our spec"], [
    ["PPS","Celanese","Fortron","Yes"],["PPS","Solvay","Ryton","Yes"],
    ["PVDF","Arkema","Kynar","No"],["PVDF","Solvay","—","No"],
    ["Nylon Liner","Ascend","HF75","Yes"],["Nylon Liner","Technor Apex","Not as good","Yes"],
    ["PP","M Holland","Braskem TI","No"],["PP","Nexeo","Braskem TI","No"],["PP","Borouge","Direct","No"],
    ["PERT","Dow","Type 2","No"],["PERT","Borouge","Type 2","No"],
    ["Tie Layers","Mitsui","Admer","No"],["Tie Layers","M Holland","Lotader via SK Plastics","No"],
    ["Nylon Backer","Ascend","—","Yes"],
    ["Aramid Fiber","Beaver Manufacturing","Teijin Twaron / Kolon para-aramid","Yes"],
    ["Aramid Fiber","Beaver Manufacturing","Teijin Technora","Yes"],
    ["Color Concentrate","Penn Color","Custom white or yellow blend","Yes"],
    ["Color Concentrate","Badger","Secondary, worse supplier","No"],
    ["Talc Filled Jacket PP","Washington Penn","Custom blend","Yes"],
    ["Talc Filled Jacket PP","RTS","Under review","Yes"]
  ]);
  const pipeT = tbl(["Nominal","Jacket OD","ID","Liner ID","Spec WT","Skin","Bond","Backer","Label","Selected"],
    PIPE_ORDER.map(k => { const p = PIPE[k], used = k === r.sizeKey;
      return { cls:used?"tot":"", cells:[k, {v:p.O===null?"—":f3(p.O),n:1}, {v:p.P===null?"—":f3(p.P),n:1},
        {v:f3(p.Q),n:1}, {v:p.R===null?"—":f4(p.R),n:1}, {v:p.V===null?"—":f3(p.V),n:1},
        {v:p.W===null?"—":f3(p.W),n:1}, {v:p.X===null?"—":f4(p.X),n:1}, p.U||"—",
        {v:used?'<span class="ok">●</span>':"",raw:true}]};
    }));
  return `<h4>Polymer price book &mdash; ${esc(BOOK ? BOOK.name : "none loaded")}</h4>${live}
    <p class="ref">Prices are served from Supabase, not from this page's source &mdash; that is what lets the
      repository be public. Switch books in the header; only an admin can change a figure.
      ${BOOK ? `Book <b>${esc(BOOK.name)}</b>, status <b>${esc(BOOK.status)}</b>, effective
      ${esc(BOOK.effective_from)}, ${BOOK.itemCount} items.` : ""}</p>
    <h4>Braid master &mdash; Inputs!N29:V41</h4>${br}
    <h4>Coupling master &mdash; Inputs!M49:T71</h4>${cp}
    <h4>Pipe size master &mdash; Inputs!N8:X24</h4>${pipeT}
    <h4>Approved suppliers &mdash; Materials!V23:X53</h4>${sup}`;
}

function sheetTrace(r) {
  const row = (cell, label, val) => [{v:cell,cls:"ref"}, label, {v:val,n:1}];
  const t = (title, rows) => `<h4>${title}</h4>` + tbl(["Cell","Quantity",{t:"Value",n:1}], rows);
  return [
    t("Material selection — Inputs!A35:A43", [
      row("A35","Liner (service × temp × sweet/sour)", matKey(r.liner)),
      row("A36","Bonding (from liner)", matKey(r.bond)),
      row("A37","Backer (temp)", matKey(r.backer)),
      row("A42","Jacket (temp)", matKey(r.jacket)),
      row("A43","Color masterbatch", matKey(r.colorMB)),
      row("B31","Braid family recommended at temp", r.braidFamily),
      row("B81","Yarn type of the selected X-braid", r.yarnType)
    ]),
    t("Geometry — Inputs!C35:D42, A56:A59", [
      row("E35","Liner ID", f3(r.linerID)+" in"),
      row("C35","Skin thickness", f3(r.skinThk)+" in"),
      row("C36","Bond thickness", f3(r.bondThk)+" in"),
      row("C37","Backer thickness", f4(r.backerThk)+" in"),
      row("C38","Base-tube spec wall", f3(r.specWT)+" in"),
      row("D38 / A56","Base tube (liner) OD", f3(r.baseOD)+" in"),
      row("A57","OD after pass 1", f3(r.A57)+" in"),
      row("A58","OD after pass 2", f3(r.A58)+" in"),
      row("A59","OD after pass 3", f3(r.A59)+" in"),
      row("E42","Jacket ID (= OD after the last pass)", f3(r.jacketID)+" in"),
      row("D42","Jacket OD", f3(r.jacketOD)+" in"),
      row("C42","Jacket wall", f4(r.jacketThk)+" in")
    ]),
    t("Braid — Inputs!B76, C56, A47:I50", [
      row("C56","Braid angle", f(r.braidAngle,4)+"°"),
      row("B76","Pitch length per foot", f(r.pitchLenPerFt,4)+" in"),
      row("F57","Pass-2 pitch", f(r.pitch2)+" in"),
      row("H58","Pass-3 pitch", f(r.pitch3)+" in"),
      row("D48","X-braid weight per pass", f(r.xWtPerPass,6)+" lbs/ft"),
      row("G48","X-braid weight, "+r.passes+" pass(es)", f4(r.xWt)+" lbs/ft"),
      row("G49","Longs weight", f4(r.longsWt)+" lbs/ft"),
      row("F82","Minimum pitch for this braid width", f(r.minPitch)+" in")
    ]),
    t("Stress rupture — Inputs!A78:B101", [
      row("B82","Slope (yarn × temperature)", f(r.slope,5)),
      row("C84","Service hours", f0(r.hours)),
      row("B83","log reference pressure", f(r.logRefP,6)),
      row("B84",r.years+"-year pressure", f0(r.refPressure)+" psi"),
      row("B87","Y intercept, log(bar)", f(r.yIntercept,6)),
      row("B88","Y intercept in PSI", f0(r.yInterceptP)+" psi"),
      row("B92","log short-term burst", f(r.logShort,6)),
      row("B93","Short-term burst (FAT min, no SF)", f0(r.shortBurst)+" psi"),
      row("B94 / A21","Target burst at 0.67 SF", f0(r.targetBurst)+" psi"),
      row("B95","Aramco (/0.8)", f0(r.aramco)+" psi"),
      row("B74","Aramco + 400", f0(r.aramco400)+" psi"),
      row("B98","1,000 hr pressure", f0(r.p1000)+" psi"),
      row("B99","Aramco factor (0.54 SF)", f0(r.aramcoFactor)+" psi"),
      row("B100","Hydrotest factor", f(r.hydroFactor,2)),
      row("B101","Hydrotest pressure", f0(r.hydroP)+" psi")
    ]),
    t("Burst from braid — Inputs!A69:F70", [
      row("F70","X-braid yarn yield", f0(r.yarnYield)+" lbs"),
      row("B70","Pass 1 burst", f0(r.burst1)+" psi"),
      row("C70","Pass 2 burst", f0(r.burst2)+" psi"),
      row("D70","Pass 3 burst", f0(r.burst3)+" psi"),
      row("E21","Burst used ("+r.passes+" pass)", f0(r.burstTotal)+" psi"),
      row("E27","API minimum burst", f0(r.minBurst)+" psi"),
      row("A24","SF added over target", f0(r.sfAdded)+" psi"),
      row("F31","Recommended min SF gap", f0(r.recMinSF)+" psi")
    ]),
    t("Coupling retention — Inputs!A103:C129", [
      row("B12","Coupling selected", r.couplingName||"—"),
      row("C103","Tensile load at hydrotest", f0(r.tensileAtHydro)+" lbs"),
      row("C104","Backer compressive yield", (r.compYield?f0(r.compYield):"—")+" psi"),
      row("C106","Stem length in ferrule", f3(r.stemLen)+" in"),
      row("C107","Liner OD circumference", f4(r.linerCircum)+" in"),
      row("C108","Longs width", f3(r.longsWidth)+" in"),
      row("C109","Strength of each long", f0(r.longsStr)+" lbs"),
      row("C110","Yarns to carry the load", f(r.yarnsNeeded,2)),
      row("C111","Yarns with half in tension", f0(r.yarnsNeeded2)),
      row("C115","Fibre area under coupling", f3(r.fiberArea)+" in²"),
      row("C116","PSI load on fibres", f0(r.fiberPSI)+" psi"),
      row("C118","Load / compressive yield", pct(r.fiberRatio)),
      row("C119","Verdict", r.couplingVerdict),
      row("C120","Pressure capacity from longs", f0(r.longsPressureCap)+" psi"),
      row("G13","Coupling min retention", f0(r.couplingMinRet)+" lbs"),
      row("G14","Coupling target retention", f0(r.couplingTgtRet)+" lbs"),
      row("G106","Max longs that fit", f0(r.maxLongs)),
      row("B52","Longs prediction", f(r.longsPrediction,2))
    ]),
    t("Downhole — Inputs!A121:C129", [
      row("C123","Suspended pipe weight", f0(r.dhSuspended)+" lbs"),
      row("C124","Total tensile load", f0(r.dhTotalLoad)+" lbs"),
      row("C125","Yarns to carry it", f(r.dhYarns,2)),
      row("C126","With half in tension", f(r.dhYarns2,2)),
      row("C127","PSI load on fibres", f0(r.dhFiberPSI)+" psi"),
      row("C128","Load / compressive yield", pct(r.dhRatio)),
      row("C129","Downhole verdict", r.dhVerdict)
    ]),
    t("Reel wrap build-up — MDS1!K3:M47", [
      row("E28","Spool flange OD (SP)", f0(r.reelSP)+" in"),
      row("G28","Hub diameter (HD)", f0(r.reelHub)+" in"),
      row("I28","Traverse (T)", f0(r.reelT)+" in"),
      row("G27","Min bend ratio", f(r.minD,2)+"D"),
      row("F37","Finished length per spool", f0(r.lenFinished)+" ft"),
      row("F34","Braid length per spool", f0(r.lenBraid)+" ft"),
      row("F31","Base length per spool", f0(r.lenBase)+" ft"),
      row("I37","Max reel capacity", f0(r.reelMax)+" ft"),
      row("F39","Total spool weight", f0(r.reelWeight)+" lbs")
    ]) + `<div class="scroll" style="margin-top:10px">` + tbl(
      ["Wrap",{t:"OD Total (in)",n:1},{t:"Added (ft)",n:1},{t:"Cumulative (ft)",n:1},{t:"Cumulative (m)",n:1}],
      r.wraps.map(w => ({ cls: (w.odTotal <= r.reelSP) ? "" : "", cells:[
        {v:f0(w.n),n:1},{v:f0(w.odTotal),n:1},{v:w.addFt?f0(w.addFt):"—",n:1},
        {v:f0(w.lenFt),n:1},{v:f0(w.lenFt/3.28),n:1}]}))) + `</div>`
  ].join("");
}

function renderPanel() {
  const r = R, p = document.getElementById("panel");
  p.innerHTML = ({
    "TDS": sheetTDS, "WO": sheetWO,
    "Materials": sheetMaterials, "Trace": sheetTrace
  }[TAB] || sheetTDS)(r);
}

/* =====================================================================
   Spool Calculator (separate)
   ===================================================================== */
function sfield(label, key, kind, extra={}) {
  const id = "sp_"+key, v = S[key];
  const ctl = kind === "select"
    ? `<select id="${id}" data-sk="${key}">` + extra.opts.map(o =>
        `<option value="${esc(o)}"${String(o)===String(v)?" selected":""}>${esc(o)}</option>`).join("") + `</select>`
    : `<input id="${id}" data-sk="${key}" type="number" value="${v}"${extra.step?` step="${extra.step}"`:""}>`;
  return `<label for="${id}">${label}</label>${ctl}<div class="u">${extra.unit||""}</div>`;
}
function renderSpoolGrid() {
  const r = SR;
  document.getElementById("spoolGrid").innerHTML = [
    `<div class="grp">Pipe</div>`,
    sfield("SRTP Pipe Size","sizeKey","select",{opts:Object.keys(SPOOL_PIPE),unit:"in"}),
    `<label>OD</label><div class="derived" id="d_sod">${f3(r.od)}</div><div class="u">±0.01"</div>`,
    `<label>ID</label><div class="derived" id="d_sid">${f3(r.id)}</div><div class="u">in</div>`,
    sfield("Design Pressure","psi","num",{unit:"psi"}),
    sfield("Project Length","lengthFt","num",{unit:"ft"}),
    `<label> </label><div class="derived" id="d_slenM">${f0(r.lengthM)}</div><div class="u">m</div>`,
    `<div class="grp">Reel hardware</div>`,
    sfield("Spool flange OD &mdash; SP","sp","select",{opts:SPOOL_SP,unit:"in"}),
    sfield("Hub diameter &mdash; HD","hub","select",{opts:SPOOL_HUB,unit:"in"}),
    sfield("Traverse &mdash; T","t","select",{opts:SPOOL_T,unit:"in"}),
    `<label>Min D (HD / OD)</label><div class="derived ${spoolDClass(r.minD)}" id="d_sminD">${f(r.minD,2)}D</div><div class="u">≥${SPOOL_MIN_D}D</div>`,
    `<div class="grp">Factors</div>`,
    sfield("Pipe weight per foot","wtPerFt","num",{step:0.01,unit:"lbs/ft"}),
    sfield("Packing efficiency","packing","num",{step:0.001,unit:"frac"})
  ].join("");
}

/* The sheet colours D10 from one rule: below 23.5 red, above it green, and
   exactly 23.5 neither. Mirrored rather than rounded to >= so the tool says
   the same thing the sheet does on the boundary. */
function spoolDClass(d) {
  if (!d) return "";
  return d < SPOOL_MIN_D ? "bad" : d > SPOOL_MIN_D ? "ok" : "";
}

function updateSpoolDerived(r) {
  const v = { d_sod:f3(r.od), d_sid:f3(r.id), d_slenM:f0(r.lengthM), d_sminD:f(r.minD,2)+"D" };
  for (const id in v) { const e = document.getElementById(id); if (e) e.textContent = v[id]; }
  /* Rebuilt in place, because the grid is not re-rendered on a spool edit. */
  const md = document.getElementById("d_sminD");
  if (md) md.className = "derived " + spoolDClass(r.minD);
}

function renderSpoolOutputs(r) {
  document.getElementById("spoolTiles").innerHTML = tiles([
    { k:"Target length per spool", v:f0(r.target)+" ft", cls:"big", s:f0(r.targetM)+" m" },
    { k:"Max reel", v:f0(r.maxReelFt)+" ft", s:f0(r.maxReelM)+" m" },
    { k:"One wrap less", v:f0(r.oneLessFt)+" ft", s:f0(r.oneLessM)+" m" },
    { k:"With packing "+pct(r.packing), v:f0(r.derated)+" ft", s:f0(r.deratedM)+" m" },
    { k:"Reels for the order", v:f0(r.nReels), s:f0(r.lengthFt)+" ft order" },
    { k:"Spool weight", v:f0(r.spoolWeight)+" lbs", s:f0(r.spoolWeight/2.2)+" kg" },
    { k:"Min bend ratio", v:f(r.minD,1)+"D", cls:spoolDClass(r.minD),
      s:`hub / pipe OD · needs ${SPOOL_MIN_D}D` },
    { k:"Hydro (MAOP×1.25)", v:f0(r.hydro)+" psi", s:"AD8" },
    { k:"Burst, Technora", v:f0(r.burstTN)+" psi", s:"MAOP × 1.84" },
    { k:"Burst, Twaron", v:f0(r.burstKN)+" psi", s:"MAOP × 2.19" }
  ]);
  document.getElementById("spoolWarns").innerHTML = r.warnings.map(w => `<li>${esc(w)}</li>`).join("");

}


/* =====================================================================
   Pricing tab — the master pricing sheet.
   Read-only for viewers and estimators; editable for admins, which is
   what the RLS policies allow. A blank price means "not priced yet" and
   is kept distinct from zero.
   ===================================================================== */
const KIND_LABEL = {
  polymer:"Polymers & compounds", braid:"Braid & longs",
  coupling:"Couplings, flanges & splices", reel:"Reels", support:"Support items"
};
const KIND_ORDER = ["polymer","braid","coupling","reel","support"];

function sheetPricing() {
  const admin = ME && ME.role === "admin";
  const usedKeys = new Set([
    matKey(R.liner), matKey(R.bond), matKey(R.backer), matKey(R.jacket), matKey(R.colorMB),
    R.xbraid, R.longsName, (R.is24T ? R.tBraid : null), R.couplingName
  ].filter(Boolean));

  const books = BOOKS.map(b =>
    `<option value="${esc(b.id)}"${BOOK && b.id === BOOK.id ? " selected":""}>${
      esc(b.name)} — ${esc(b.status)}</option>`).join("");

  const header = `
    <div class="savebar">
      <select id="pbPick" title="Price book to view or edit">${books}</select>
      ${admin ? `
        <button id="pbCopy">Duplicate as draft</button>
        ${BOOK && BOOK.status !== "active" ? `<button class="pri" id="pbActivate">Make active</button>` : ""}
      ` : ""}
      <span id="pbStatus"></span>
    </div>
    <p class="ref">${BOOK ? `<b>${esc(BOOK.name)}</b> · ${esc(BOOK.status)} · effective ${esc(BOOK.effective_from)}
      · ${SHEET_ROWS.length} items, ${SHEET_ROWS.filter(i=>i.price!=null).length} priced.` : ""}
      ${admin ? "Edit a price and it saves when you leave the box. Blank means not priced yet, which the engine reports rather than costing as zero."
              : "Only an administrator can change prices."}</p>`;

  const section = kind => {
    const rows = SHEET_ROWS.filter(i => i.kind === kind);
    if (!rows.length && !admin) return "";
    const body = rows.map(i => {
      const used = usedKeys.has(i.item_key);
      const priceCell = admin
        ? `<input class="pbPrice" data-id="${esc(i.id)}" type="number" step="0.0001" min="0"
             value="${i.price == null ? "" : i.price}" placeholder="not set"
             style="width:100px;text-align:right">`
        : (i.price == null ? `<span class="wn">not set</span>` : money(i.price, 4));
      return { cls: used ? "tot" : "", cells: [
        i.label || i.item_key,
        { v: `<span class="ref">${esc(i.item_key)}</span>`, raw:true },
        { v: priceCell, n:1, raw:true },
        i.unit,
        i.source_note || "—",
        { v: used ? '<span class="ok">● in this design</span>' : "", raw:true },
        { v: admin ? `<button data-rm="${esc(i.id)}" title="Remove this item">×</button>` : "", raw:true }
      ]};
    });
    const addRow = admin ? `
      <div class="savebar" style="margin:8px 0 0">
        <input class="pbNewKey"   data-kind="${kind}" placeholder="Item key (must match the engine)" style="flex:1 1 240px">
        <input class="pbNewLabel" data-kind="${kind}" placeholder="Display label" style="flex:1 1 160px">
        <input class="pbNewPrice" data-kind="${kind}" type="number" step="0.0001" placeholder="price" style="width:100px">
        <button data-add="${kind}">Add</button>
      </div>` : "";
    return `<h4>${esc(KIND_LABEL[kind])}</h4>` + tbl(
      ["Item","Key",{t:"Price",n:1},"Unit","Note","","",], body) + addRow;
  };

  return header + KIND_ORDER.map(section).join("") + `
    <p class="ref" style="margin-top:20px">Polymer and braid prices drive the $/ft cost build-up.
    The part costs below feed quoting.</p>`
    + PARTSUI.partsSection()
    + PARTSUI.speedsSection()
    + PARTSUI.settingsSection();
}

async function reloadSheet() {
  if (!BOOK) { SHEET_ROWS = []; return; }
  try { SHEET_ROWS = await DB.loadPriceSheet(BOOK.id); }
  catch (err) { SHEET_ROWS = []; }
}

function pbStatus(msg, bad) {
  const el = document.getElementById("pbStatus");
  if (!el) return;
  el.textContent = msg; el.className = bad ? "bad" : "ok";
  if (!bad) setTimeout(() => { if (el.textContent === msg) el.textContent = ""; }, 3000);
}

/* Save a price on blur, not on keystroke, so typing is never interrupted. */
document.addEventListener("change", async e => {
  const box = e.target.closest(".pbPrice");
  if (!box) return;
  try {
    await DB.setItemPrice(box.dataset.id, box.value === "" ? null : box.value);
    const row = SHEET_ROWS.find(i => i.id === box.dataset.id);
    if (row) row.price = box.value === "" ? null : Number(box.value);
    await useBook(BOOK.id);          // re-cost the design against the new figure
    pbStatus("Saved.");
  } catch (err) { pbStatus(err.message, true); }
});

document.addEventListener("click", async e => {
  const add = e.target.closest("[data-add]");
  const rm  = e.target.closest("[data-rm]");
  const cp  = e.target.closest("#pbCopy");
  const act = e.target.closest("#pbActivate");

  if (add) {
    const kind = add.dataset.add;
    const q = s => document.querySelector(`.${s}[data-kind="${kind}"]`);
    const key = q("pbNewKey").value.trim();
    if (!key) { pbStatus("An item key is required.", true); return; }
    try {
      await DB.addItem(BOOK.id, { kind, item_key: key,
        label: q("pbNewLabel").value.trim(), price: q("pbNewPrice").value });
      await useBook(BOOK.id);
      pbStatus(`Added ${key}.`);
    } catch (err) { pbStatus(err.message, true); }
  }

  if (rm) {
    if (!confirm("Remove this item from the price book?")) return;
    try { await DB.removeItem(rm.dataset.rm); await useBook(BOOK.id); pbStatus("Removed."); }
    catch (err) { pbStatus(err.message, true); }
  }

  if (cp) {
    const name = prompt("Name for the new draft book:",
                        `${BOOK.name} (revised ${new Date().toISOString().slice(0,10)})`);
    if (!name) return;
    try {
      const b = await DB.copyPriceBook(BOOK.id, name, new Date().toISOString().slice(0,10));
      BOOKS = await DB.listPriceBooks();
      await useBook(b.id);
      pbStatus(`Created "${name}" as a draft.`);
    } catch (err) { pbStatus(err.message, true); }
  }

  if (act) {
    if (!confirm(`Make "${BOOK.name}" the active price book? Every new costing will use it.`)) return;
    try {
      await DB.activatePriceBook(BOOK.id);
      BOOKS = await DB.listPriceBooks();
      await useBook(BOOK.id);
      pbStatus("Activated.");
    } catch (err) { pbStatus(err.message, true); }
  }
});

document.addEventListener("change", async e => {
  if (e.target.id !== "pbPick") return;
  await useBook(e.target.value);
});


/* =====================================================================
   Users tab — admin only.
   Role and activation are ordinary table writes guarded by RLS. Creating
   and deleting accounts goes through the admin-users Edge Function,
   because only it holds the service-role key.
   ===================================================================== */
let USERS = [];

function sheetUsers() {
  if (!ME || ME.role !== "admin")
    return `<h4>Users</h4><p class="ref">Only an administrator can manage accounts.
      You are signed in as <b>${esc(ME ? ME.role : "?")}</b>.</p>`;

  const rows = USERS.map(u => {
    const self = ME && u.id === ME.id;
    return { cls: self ? "tot" : "", cells: [
      u.full_name || "—",
      u.email,
      { v: `<select class="usrRole" data-id="${esc(u.id)}"${self ? " disabled" : ""}>` +
           ["viewer","estimator","admin"].map(r =>
             `<option value="${r}"${u.role===r?" selected":""}>${r}</option>`).join("") +
           `</select>`, raw:true },
      { v: u.is_active
            ? `<span class="ok">active</span>`
            : `<span class="wn">pending</span>`, raw:true },
      { v: self ? `<span class="ref">you</span>` : `
          <button data-act="${esc(u.id)}" data-to="${u.is_active ? "off" : "on"}">${
            u.is_active ? "Deactivate" : "Activate"}</button>
          <button data-pw="${esc(u.id)}">Reset password</button>
          <button data-delu="${esc(u.id)}">Delete</button>`, raw:true }
    ]};
  });

  return `<h4>Team accounts</h4>` +
    tbl(["Name","Email","Role","Status","Actions"], rows) + `
    <p class="ref">A role change saves immediately. <b>viewer</b> reads designs and prices,
      <b>estimator</b> can also save designs, <b>admin</b> can additionally change prices and
      manage accounts. You cannot change your own role or delete yourself, and the last active
      administrator cannot be removed.</p>

    <h4>Add an account</h4>
    <div class="savebar">
      <input id="nuName"  placeholder="Full name" style="flex:1 1 150px">
      <input id="nuEmail" type="email" placeholder="Email" style="flex:1 1 200px">
      <input id="nuPass"  type="text" placeholder="Temporary password (min 10)" style="flex:1 1 200px">
      <select id="nuRole">
        <option value="viewer">viewer</option>
        <option value="estimator" selected>estimator</option>
        <option value="admin">admin</option>
      </select>
      <button class="pri" id="nuAdd">Create</button>
      <span id="usrStatus"></span>
    </div>
    <p class="ref">The account works immediately &mdash; no confirmation email. Give the person
      the temporary password and have them change it. Creating accounts runs in a server-side
      function that holds the privileged key; the browser never sees it.</p>`;
}

async function reloadUsers() {
  if (!ME || ME.role !== "admin") { USERS = []; return; }
  try { USERS = await DB.listProfiles(); } catch (err) { USERS = []; }
}

function usrStatus(msg, bad) {
  const el = document.getElementById("usrStatus");
  if (!el) { if (bad) alert(msg); return; }
  el.textContent = msg; el.className = bad ? "bad" : "ok";
  if (!bad) setTimeout(() => { if (el.textContent === msg) el.textContent = ""; }, 3500);
}

document.addEventListener("change", async e => {
  const sel = e.target.closest(".usrRole");
  if (!sel) return;
  try {
    await DB.setProfile(sel.dataset.id, { role: sel.value });
    await reloadUsers(); if (PAGES) PAGES.refresh();
    usrStatus("Role updated.");
  } catch (err) { usrStatus(err.message, true); }
});

document.addEventListener("click", async e => {
  const act = e.target.closest("[data-act]");
  const pw  = e.target.closest("[data-pw]");
  const del = e.target.closest("[data-delu]");
  const add = e.target.closest("#nuAdd");

  if (act) {
    try {
      await DB.setProfile(act.dataset.act, { is_active: act.dataset.to === "on" });
      await reloadUsers(); if (PAGES) PAGES.refresh();
      usrStatus(act.dataset.to === "on" ? "Activated." : "Deactivated.");
    } catch (err) { usrStatus(err.message, true); }
  }

  if (pw) {
    const p = prompt("New password for this account (at least 10 characters):");
    if (!p) return;
    try { await DB.resetPassword(pw.dataset.pw, p); usrStatus("Password reset."); }
    catch (err) { usrStatus(err.message, true); }
  }

  if (del) {
    const u = USERS.find(x => x.id === del.dataset.delu);
    if (!confirm(`Delete the account for ${u ? u.email : "this user"}? This cannot be undone. `
               + `Any designs they saved are kept and reassigned to you.`)) return;
    try { await DB.deleteUser(del.dataset.delu); await reloadUsers(); if (PAGES) PAGES.refresh();
          usrStatus("Account deleted."); }
    catch (err) { usrStatus(err.message, true); }
  }

  if (add) {
    const name  = document.getElementById("nuName").value.trim();
    const email = document.getElementById("nuEmail").value.trim();
    const pass  = document.getElementById("nuPass").value;
    const role  = document.getElementById("nuRole").value;
    if (!email || !pass) { usrStatus("Email and a temporary password are required.", true); return; }
    try {
      await DB.createUser(email, pass, role, name);
      await reloadUsers(); if (PAGES) PAGES.refresh();
      usrStatus(`Created ${email} as ${role}.`);
    } catch (err) { usrStatus(err.message, true); }
  }
});

/* =====================================================================
   wiring
   ===================================================================== */
/* recalc({rebuild}) — rebuild:true re-creates the input controls (boot, reset).
   Plain recalc() leaves every control untouched and only refreshes read-outs and
   the sheets below, so typing is never interrupted. */
function recalc(opts = {}) {
  R  = solve({ ...I, prices: PRICES, priceBookName: BOOK ? BOOK.name : null });
  SR = solveSpool(S);
  if (opts.rebuild) { SCRAP_RAW = null; renderInputs(); renderSpoolGrid(); renderTabs(); }
  updateDerived(R);
  updateSpoolDerived(SR);
  renderDisplay();
  renderPanel();
  renderSpoolOutputs(SR);
  save();
}

/* A number field is blank or half-typed ("", "-", "3.") for a keystroke or two.
   Keep the last good value for the engine but leave the box alone. */
function readNum(el, current) {
  if (el.value.trim() === "") return current;
  const v = parseFloat(el.value);
  return Number.isFinite(v) ? v : current;
}
const NUMERIC_I = new Set(["lengthFt","psi","degF","years","passes","longsQty","pitch",
  "colorPct","margin","reelSP","reelHub","reelT","reelLenFt","tPitch","tPasses"]);

document.addEventListener("input", e => {
  const k = e.target.dataset.k, sk = e.target.dataset.sk;
  /* The TDS tab's own control. It changes no engineering value, so it redraws
     that panel alone instead of re-solving — and because the redraw replaces
     the box being typed in, the caret is put back where it was. */
  const tk = e.target.dataset.tdsk;
  if (tk === "scrapPct") {
    const typed = parseFloat(e.target.value);
    if (e.target.value.trim() !== "" && Number.isFinite(typed))
      I.scrapPct = Math.min(Math.max(typed, 0), 99) / 100;
    SCRAP_RAW = e.target.value;
    const pos = e.target.selectionStart;
    renderPanel(); save();
    const back = document.getElementById("tdsScrap");
    if (back) { back.focus(); try { back.setSelectionRange(pos, pos); } catch (err) {} }
    return;
  }
  if (k) {
    I[k] = (e.target.type === "number" || NUMERIC_I.has(k)) ? readNum(e.target, I[k]) : e.target.value;

    /* Changing the duty invalidates the braid, so re-solve it. Changing the
       braid itself does not, which is what keeps manual edits sticking.

       The re-solve writes the new braid into the existing controls rather
       than rebuilding the grid. Rebuilding replaced every input mid-edit,
       so a duty field could not be cleared or freely typed into — the box
       was recreated from the model on each keystroke. */
    if (AUTO_CFG && DUTY_KEYS.includes(k)) {
      runOptimise(false);
      syncBraidControls();
      recalc();
      return;
    }
    recalc();
  } else if (sk) {
    S[sk] = (sk === "sizeKey") ? e.target.value : readNum(e.target, S[sk]);
    recalc();
  }
});
/* The TDS tab's Print / PDF button. The panel is re-rendered constantly, so
   the listener is on the document rather than the button. */
document.addEventListener("click", e => {
  const b = e.target.closest && e.target.closest("#tdsPrint");
  if (b) { e.preventDefault(); printTDS(); }
});

/* Leaving the scrap box hands it back to the formatter. */
document.addEventListener("change", e => {
  if (e.target.dataset && e.target.dataset.tdsk === "scrapPct") {
    SCRAP_RAW = null; renderPanel();
  }
});
document.getElementById("tabs").addEventListener("click", e => {
  const b = e.target.closest("button[data-tab]"); if (!b) return;
  SCRAP_RAW = null;
  TAB = b.dataset.tab; renderTabs(); renderPanel(); save();
});
document.getElementById("priceBasis").addEventListener("change", async e => {
  await useBook(e.target.value);
});
document.getElementById("resetBtn").addEventListener("click", () => {
  if (isDirty() && !confirm(CURRENT_DESIGN
      ? `"${CURRENT_DESIGN.name}" has unsaved changes. Reset and lose them?`
      : "There are unsaved changes. Reset and lose them?")) return;
  I = { ...DEFAULTS, priceBookId: I.priceBookId };
  S = { ...SPOOL_DEFAULTS };
  CURRENT_DESIGN = null; BASELINE = null;
  recalc({rebuild:true});
});
document.getElementById("themeBtn").addEventListener("click", () => {
  const cur = document.documentElement.getAttribute("data-theme");
  const next = cur === "dark" ? "light" : cur === "light" ? "dark"
    : (matchMedia("(prefers-color-scheme: dark)").matches ? "light" : "dark");
  document.documentElement.setAttribute("data-theme", next);
  try{ localStorage.setItem(LS+"-theme", next); }catch(e){}
});

/* =====================================================================
   price book + designs
   ===================================================================== */
async function useBook(bookId) {
  BOOK = await DB.loadPriceBook(bookId || null);
  PRICES = BOOK.prices;
  I.priceBookId = BOOK.id;
  await reloadSheet();
  await reloadUsers();
  await PARTSUI.load(BOOK.id);
  await QUOTESUI.loadRefs(BOOK.id);
  const sel = document.getElementById("priceBasis");
  if (sel) sel.value = BOOK.id;
  if (PAGES) PAGES.refresh();   // keep the pricing page in step with the book
  recalc();
}

function renderBookPicker() {
  const sel = document.getElementById("priceBasis");
  sel.innerHTML = BOOKS.map(b =>
    `<option value="${esc(b.id)}"${BOOK && b.id === BOOK.id ? " selected" : ""}>${
      esc(b.name)}${b.status === "active" ? " (active)" : ` (${esc(b.status)})`}</option>`).join("");
}

async function refreshDesignList() {
  const host = document.getElementById("designList");
  if (!host) return;
  try {
    DESIGN_ROWS = await DB.listDesigns();
    DESIGN_OPTS = DESIGN_ROWS.map(d => ({ id: d.id, name: d.name, client: d.client }));
    if (PAGES && document.getElementById("cdsPick")) PAGES.refresh();
    renderDesignList();
  } catch (err) { host.innerHTML = `<p class="bad" style="margin:0">${esc(err.message)}</p>`; }
}

/* Filtered in place from the rows already fetched, so typing never waits on
   the network and never rebuilds the box under the caret. All words must
   match, against the name, the client and the duty summary. */
/* The duty a saved design was built for. The summary holds it for designs
   saved since summaries existed; inputs is the fallback. */
function designDuty(d) {
  const s = d.summary || {}, i = d.inputs || {};
  return { size: s.sizeKey ?? i.sizeKey ?? "", psi: s.psi ?? i.psi ?? "",
           degF: s.degF ?? i.degF ?? "" };
}
/* The designs on show: search text AND the duty filters. One definition, so
   the list, the count and the CSV cannot disagree about what is showing. */
function visibleDesigns() {
  const words = DESIGN_SEARCH.toLowerCase().split(/\s+/).filter(Boolean);
  const text = d => d.summary
    ? `${d.summary.sizeKey ?? ""} ${d.summary.psi ?? ""} ${d.summary.degF ?? ""} ${d.summary.app ?? ""}`
    : "";
  const f = DESIGN_FILTER;
  return DESIGN_ROWS.filter(d => {
    const u = designDuty(d);
    if (f.size && String(u.size) !== f.size) return false;
    if (f.psi  && String(u.psi)  !== f.psi)  return false;
    if (f.degF && String(u.degF) !== f.degF) return false;
    const hay = `${d.name} ${d.client || ""} ${text(d)} ${d.notes || ""}`.toLowerCase();
    return words.every(w => hay.includes(w));
  });
}
/* Options come off every saved design, not the filtered set, so choosing one
   filter cannot empty the others. */
function renderDesignFilters() {
  const host = document.getElementById("designFilters");
  if (!host) return;
  const duties = DESIGN_ROWS.map(designDuty);
  const uniq = k => [...new Set(duties.map(d => d[k]).filter(v => v !== "" && v != null))]
    .sort((a, b) => String(a).localeCompare(String(b), undefined, { numeric:true }));
  const sel = (k, label, fmt) => `<select data-dfil="${k}" title="Filter by ${label}">`
    + `<option value="">${label}: all</option>`
    + uniq(k).map(v => `<option value="${esc(String(v))}"`
        + `${String(DESIGN_FILTER[k]) === String(v) ? " selected" : ""}>${esc(fmt(v))}</option>`).join("")
    + `</select>`;
  /* Named "Clear filters" rather than "Clear", because "Clear compare" sits
     on the same row and the two undo different things. */
  const anySet = !!(DESIGN_FILTER.size || DESIGN_FILTER.psi || DESIGN_FILTER.degF || DESIGN_SEARCH);
  host.innerHTML = sel("size", "Size", v => `${v} in`)
                 + sel("psi",  "MAOP", v => `${f0(v)} psi`)
                 + sel("degF", "Temp", v => `${f0(v)} °F`)
                 + `<button data-dclear${anySet ? "" : " disabled"}`
                 + ` title="Clear the size, MAOP and temperature filters and the search box"`
                 + `>Clear filters</button>`;
}

function renderDesignList() {
  const host = document.getElementById("designList");
  if (!host) return;
  renderDesignFilters();
  const rows = visibleDesigns();
  const count = document.getElementById("designCount");
  const filtered = rows.length !== DESIGN_ROWS.length;
  if (count) count.textContent = filtered
    ? `${rows.length} of ${DESIGN_ROWS.length}` : `${DESIGN_ROWS.length} saved`;
  if (!DESIGN_ROWS.length) { host.innerHTML = `<p class="muted" style="margin:0">No saved designs yet.</p>`; return; }
  if (!rows.length) { host.innerHTML = `<p class="muted" style="margin:0">Nothing matches that.</p>`;
    renderCompare(); return; }
  host.innerHTML = tbl(["","",  "Name","Client",{t:"MAOP",n:1},{t:"Temp",n:1},
                        {t:"$/ft",n:1},{t:"lb/ft",n:1},{t:"Burst",n:1},"Updated",""],
      rows.map(d => {
        const h = healthOf(d), u = designDuty(d);
        return [
        {v:`<input type="checkbox" class="cmpbox" data-cmp="${esc(d.id)}"`
           + `${COMPARE.has(d.id) ? " checked" : ""} title="Compare this design">`, raw:true},
        {v:`<span class="hdot h-${h.state}" title="${esc(h.why)}"></span>`, raw:true},
        {v: esc(d.name) + (d.notes
            ? `<br><span class="ref" style="font-weight:400">${esc(d.notes)}</span>` : ""),
          raw:true},
        d.client || "—",
        {v: u.psi  !== "" && u.psi  != null ? f0(u.psi)  + " psi" : "—", n:1},
        {v: u.degF !== "" && u.degF != null ? f0(u.degF) + " °F" : "—", n:1},
        {v: d.summary?.costPerFt != null ? money(d.summary.costPerFt) : "—", n:1},
        {v: d.summary?.weightPerFt != null ? f3(d.summary.weightPerFt) : "—", n:1},
        {v: d.summary?.burst != null ? f0(d.summary.burst) + " psi" : "—", n:1},
        new Date(d.updated_at).toLocaleDateString(),
        {v:`<button data-open="${esc(d.id)}">Open</button> <button data-del="${esc(d.id)}">Delete</button>`, raw:true}
      ];}));
  renderCompare();
}

/* Side-by-side comparison of the ticked designs. Each is re-solved against
   the price book loaded now rather than read from its stored summary, so the
   columns are comparable even when the designs were saved months apart. */
/* ---------------------------------------------------------------- CSV */
/* Excel treats a leading =, +, - or @ as a formula, so a value starting with
   one is prefixed with an apostrophe. Without it a design named "=SUM(A1)"
   would execute on open - and a part number beginning with - would vanish
   into a formula error. */
function csvCell(v) {
  let t = v == null ? "" : String(v);
  if (/^[=+\-@]/.test(t)) t = "'" + t;
  return /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
}
function toCSV(head, rows) {
  return [head, ...rows].map(r => r.map(csvCell).join(",")).join("\r\n");
}
function downloadCSV(name, text) {
  /* The BOM is what makes Excel read it as UTF-8; without it the degree sign
     in "221 °F" arrives mangled. */
  const blob = new Blob(["﻿" + text], { type:"text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function exportDesignsCSV() {
  /* Whatever the list is showing is what gets exported. */
  const rows = visibleDesigns();
  const out = rows.map(d => {
    let r = null;
    try { r = d.inputs ? solve({ ...DEFAULTS, ...d.inputs, prices: PRICES }) : null; } catch (e) {}
    const h = healthOf(d);
    return [d.name, d.client || "", d.notes || "",
      r ? r.sizeKey : d.summary?.sizeKey ?? "", r ? r.psi : d.summary?.psi ?? "",
      r ? r.degF : d.summary?.degF ?? "", r ? r.app : d.summary?.app ?? "",
      r ? String(r.xbraid).replace(/ \(.*/, "") : "", r ? r.pitch : "", r ? r.passes : "",
      r ? String(r.longsName).replace(/ \(.*/, "") : "", r ? r.longsQty : "",
      r ? r.costPerFt.toFixed(4) : "", r ? r.sellPerFt.toFixed(4) : "",
      r ? r.weightPerFt.toFixed(4) : "", r ? Math.round(r.burstTotal) : "",
      r ? Math.round(r.targetBurstR) : "", r ? (r.strainRatio*100).toFixed(1) : "",
      r ? (r.fiberRatio*100).toFixed(1) : "",
      h.state, h.state === "ok" ? "" : h.why,
      new Date(d.updated_at).toISOString().slice(0,10)];
  });
  downloadCSV(`srtp-designs-${new Date().toISOString().slice(0,10)}.csv`,
    toCSV(["Design","Client","Note","Size","MAOP psi","Temp F","Application",
           "X-braid","Pitch in","Passes","Longs","Longs qty","Cost $/ft","Sell $/ft",
           "Weight lb/ft","Burst psi","Design burst psi","Longs strain %",
           "Coupling retention %","Health","Health detail","Updated"], out));
  setStatus(`Exported ${out.length} design${out.length===1?"":"s"} to CSV.`);
}

function renderCompare() {
  const host = document.getElementById("designCompare");
  if (!host) return;
  const picked = DESIGN_ROWS.filter(d => COMPARE.has(d.id));
  if (picked.length < 2) {
    host.innerHTML = picked.length === 1
      ? `<p class="ref" style="margin:8px 0 0">Tick a second design to compare.</p>` : "";
    return;
  }
  const cols = [];
  for (const d of picked) {
    try { cols.push({ d, r: solve({ ...DEFAULTS, ...d.inputs, prices: PRICES }), h: healthOf(d) }); }
    catch (err) { cols.push({ d, r:null, h:healthOf(d) }); }
  }
  const line = (label, pick, cls) => ({ cells: [{ v:label, k:1 }].concat(
    cols.map(c => c.r ? pick(c.r, c) : { v:"—" })), cls });
  /* Mark the cheapest and the strongest, which is the whole point of putting
     them side by side. Ties are not marked, since there is no winner. */
  const costs = cols.filter(c=>c.r).map(c => c.r.costPerFt);
  const bursts = cols.filter(c=>c.r).map(c => c.r.burstTotal);
  const minCost = Math.min(...costs), maxBurst = Math.max(...bursts);
  const only = (arr, v) => arr.filter(x => x === v).length === 1;
  const win = txt => `<b class="cmpwin">${txt}</b>`;
  host.innerHTML = tbl(["", ...cols.map(c => esc(c.d.name))], [
    line("Health", (r,c) => ({ v:`<span class="hdot h-${c.h.state}" title="${esc(c.h.why)}"></span>`
      + `<span class="ref"> ${c.h.state === "ok" ? "passes" : c.h.state === "warn" ? "allowed" : "fails"}</span>`, raw:true })),
    line("Size", r => r.sizeKey),
    line("MAOP", r => f0(r.psi) + " psi"),
    line("Temperature", r => f0(r.degF) + " °F"),
    line("X-braid", r => String(r.xbraid).replace(/ \(.*/, "")),
    line("Pitch", r => f(r.pitch) + " in"),
    line("Passes", r => String(r.passes)),
    line("Longs", r => `${f0(r.longsQty)} × ` + String(r.longsName).replace(/ \(.*/, "")),
    line("Cost", r => ({ v: (only(costs, r.costPerFt) && r.costPerFt === minCost)
      ? win(money(r.costPerFt) + "/ft") : money(r.costPerFt) + "/ft", raw:true })),
    line("Sell", r => money(r.sellPerFt) + "/ft"),
    line("Weight", r => f3(r.weightPerFt) + " lb/ft"),
    line("Burst", r => ({ v: (only(bursts, r.burstTotal) && r.burstTotal === maxBurst)
      ? win(f0(r.burstTotal) + " psi") : f0(r.burstTotal) + " psi", raw:true })),
    line("Design burst target", r => f0(r.targetBurstR) + " psi"),
    line("Longs strain", r => pct(r.strainRatio)),
    line("Coupling retention", r => pct(r.fiberRatio)),
    line("Reel capacity", r => f0(r.lenFinished) + " ft")
  ]);
}

async function openDesign(id) {
  const d = await DB.loadDesign(id);
  I = { ...DEFAULTS, ...d.inputs };
  CURRENT_DESIGN = { id: d.id, name: d.name, client: d.client };
  if (d.price_book_id && (!BOOK || d.price_book_id !== BOOK.id)) {
    try { await useBook(d.price_book_id); } catch (_) {}
  }
  // Set the client before the rebuild, so the Designer's own Client Name
  // field shows it too — the two are one value, not two.
  if (d.client) I.client = d.client;
  recalc({ rebuild: true });
  document.getElementById("designName").value = d.name;
  document.getElementById("designClient").value = I.client || "";
  /* Before markBaseline, which now reads this field: taking the baseline
     first would capture the previous design's note and flag the freshly
     opened design as already modified. */
  document.getElementById("designNote").value = d.notes || "";
  markBaseline(); showDirty();
  setStatus(`Opened "${d.name}".`);
}

async function doSave(asCopy) {
  const nameEl = document.getElementById("designName");
  let   name   = nameEl.value.trim();
  const client = document.getElementById("designClient").value.trim() || I.client;
  const notes  = document.getElementById("designNote").value.trim();
  if (!name) { setStatus("Give the design a name first.", true); return; }
  /* A copy under the same name would be two rows you cannot tell apart, so
     it gets one - rename it and the suffix goes. */
  if (asCopy && CURRENT_DESIGN && name === CURRENT_DESIGN.name) {
    name = `${name} copy`; nameEl.value = name;
  }
  const summary = {
    costPerFt: R.costPerFt, weightPerFt: R.weightPerFt, burst: R.burstTotal,
    sizeKey: R.sizeKey, psi: R.psi, degF: R.degF, sour: R.sour, app: R.app,
    sellPerFt: R.sellPerFt, lengthFt: R.lengthFt
  };
  try {
    const saved = await DB.saveDesign({
      id: asCopy ? null : CURRENT_DESIGN?.id, name, client, notes, inputs: I, summary,
      priceBookId: BOOK ? BOOK.id : null
    });
    CURRENT_DESIGN = { id: saved.id, name: saved.name, client: saved.client };
    markBaseline(); showDirty();
    setStatus(asCopy ? `Saved a copy as "${saved.name}".` : `Saved "${saved.name}".`);
    refreshDesignList();
    // The Quotes page keeps its own copy of the design list; refresh it so a
    // newly saved design can be quoted without reloading the site.
    await QUOTESUI.reloadDesigns();
    await MDS.reloadDesigns();
    if (PAGES) PAGES.refresh();
  } catch (err) { setStatus(err.message, true); }
}

/* The inputs as last opened or saved. */
/* The note is saved with the design but is not part of I, so it has to be
   folded into the baseline explicitly - otherwise a note typed and never
   saved reads as "no unsaved changes" and is lost on the next Open. */
const noteVal = () => {
  const el = document.getElementById("designNote");
  return el ? el.value.trim() : "";
};
function markBaseline() { BASELINE = JSON.stringify([I, noteVal()]); }
function isDirty() { return !!BASELINE && JSON.stringify([I, noteVal()]) !== BASELINE; }
function showDirty() {
  renderDesignsBox();
  const el = document.getElementById("dirtyFlag");
  if (!el) return;
  const d = isDirty();
  el.textContent = d
    ? (CURRENT_DESIGN ? `● unsaved changes to "${CURRENT_DESIGN.name}"` : "● unsaved")
    : "";
}

function setStatus(msg, bad) {
  const el = document.getElementById("saveStatus");
  if (!el) return;
  el.textContent = msg;
  el.className = bad ? "bad" : "ok";
  if (!bad) setTimeout(() => { if (el.textContent === msg) el.textContent = ""; }, 4000);
}

document.addEventListener("click", async e => {
  const open = e.target.closest("[data-open]"), del = e.target.closest("[data-del]");
  if (open) { try { await openDesign(open.dataset.open); } catch (err) { setStatus(err.message, true); } }
  if (del) {
    if (!confirm("Delete this design? This cannot be undone.")) return;
    try { await DB.deleteDesign(del.dataset.del);
          if (CURRENT_DESIGN?.id === del.dataset.del) CURRENT_DESIGN = null;
          refreshDesignList();
          await QUOTESUI.reloadDesigns();
    await MDS.reloadDesigns();
          if (PAGES) PAGES.refresh();
          setStatus("Deleted."); }
    catch (err) { setStatus(err.message, true); }
  }
});
/* Click anything carrying data-copy to put it on the clipboard. These codes
   get typed into labels, the ERP and emails, so selecting them by hand is
   the sort of thing that goes wrong once and matters. */
document.addEventListener("click", async e => {
  const el = e.target.closest("[data-copy]");
  if (!el) return;
  const text = el.dataset.copy;
  const was = el.textContent;
  const say = msg => { el.textContent = was + msg;
    setTimeout(() => { if (el.textContent !== was) el.textContent = was; }, 1600); };
  try {
    await navigator.clipboard.writeText(text);
    say("  ✓ copied");
  } catch (err) {
    /* Blocked clipboard, an unfocused window or an insecure origin: select
       it so Ctrl+C still works, and say so where the click happened. */
    const rg = document.createRange(); rg.selectNodeContents(el);
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(rg);
    say("  — press Ctrl+C");
  }
});

document.getElementById("saveBtn").addEventListener("click", () => doSave(false));
document.getElementById("saveCopyBtn").addEventListener("click", () => doSave(true));
document.getElementById("designSearch").addEventListener("input", e => {
  DESIGN_SEARCH = e.target.value;      // filtered from rows already fetched
  renderDesignList();
});
document.getElementById("designNote").addEventListener("input", showDirty);
document.getElementById("exportDesignsBtn").addEventListener("click", exportDesignsCSV);
document.addEventListener("change", e => {
  const box = e.target.closest("[data-cmp]");
  if (!box) return;
  if (box.checked) COMPARE.add(box.dataset.cmp); else COMPARE.delete(box.dataset.cmp);
  renderCompare();
});
document.addEventListener("click", e => {
  if (!e.target.closest("#cmpClear")) return;
  COMPARE.clear(); renderDesignList();
});
document.addEventListener("click", e => {
  if (e.target.closest("[data-dclear]")) {
    /* The search box narrows the list exactly as the dropdowns do, so it is
       part of what "clear the filters" means. */
    DESIGN_FILTER = { size:"", psi:"", degF:"" };
    DESIGN_SEARCH = "";
    const box = document.getElementById("designSearch");
    if (box) box.value = "";
    renderDesignList();
    return;
  }
  if (e.target.closest("[data-sclear]")) {
    STD_FILTER = { nom:"", psi:"", degF:"" };
    const host = document.getElementById("standardPane");
    if (host) host.innerHTML = standardHTML();
  }
});
document.addEventListener("change", e => {
  const sf = e.target.closest("[data-sfil]");
  if (sf) {
    STD_FILTER[sf.dataset.sfil] = sf.value;
    const host = document.getElementById("standardPane");
    if (host) host.innerHTML = standardHTML();
    return;
  }
  const f = e.target.closest("[data-dfil]");
  if (!f) return;
  DESIGN_FILTER[f.dataset.dfil] = f.value;
  renderDesignList();
});
document.getElementById("newBtn").addEventListener("click", () => {
  CURRENT_DESIGN = null; BASELINE = null; showDirty();
  document.getElementById("designName").value = "";
  document.getElementById("designClient").value = I.client;
  document.getElementById("designNote").value = "";
  setStatus("Started a new design. Saving will create a new record.");
});

/* =====================================================================
   boot — nothing renders until there is a session with an active profile
   ===================================================================== */
const $ = id => document.getElementById(id);

function showGate(view, msg, bad) {
  $("gate").hidden = view !== "signin" && view !== "pending";
  $("app").hidden  = view !== "app";
  $("signinForm").hidden = view !== "signin";
  $("pendingBox").hidden = view !== "pending";
  const m = $("signinMsg");
  if (m) { m.textContent = msg || ""; m.className = bad ? "bad" : "muted"; }
}

async function enterApp(profile) {
  ME = profile;
  // The build id is shown so a stale cached copy is identifiable at a glance.
  $("whoami").textContent = `${profile.full_name || profile.email} · ${profile.role} · ${BUILD}`;
  BOOKS = await DB.listPriceBooks();
  renderBookPicker();
  await useBook(I.priceBookId && BOOKS.some(b => b.id === I.priceBookId) ? I.priceBookId : null);
  renderBookPicker();
  showGate("app");

  // The parts UI borrows this module's formatters so the look stays consistent.
  PARTSUI.init({
    tbl, esc, money, f0,
    isAdmin: () => ME && ME.role === "admin",
    bookId:  () => BOOK && BOOK.id,
    refresh: () => { if (PAGES) PAGES.refresh(); }
  });

  QUOTESUI.init({
    tbl, esc, money, f0, f, tiles,
    isAdmin: () => ME && ME.role === "admin",
    bookId:  () => BOOK && BOOK.id,
    prices:  () => PRICES,
    refresh: () => { if (PAGES) PAGES.refresh(); }
  });
  // loadRefs already ran inside useBook() above.
  await QUOTESUI.loadList();

  MDS.init({
    tbl, esc, money, f, f0, f3, f4,
    bookId:  () => BOOK && BOOK.id,
    prices:  () => PRICES,
    inputs:  () => ({ ...I }),
    solved:  () => R,
    refresh: () => { if (PAGES) PAGES.refresh(); }
  });
  await MDS.load();

  /* The Laser page composes the mark text from the solved design, so it
     needs the same read-only view of it that MDS takes. */
  LASER.init({ esc, solved: () => R, inputs: () => ({ ...I }) });

  PAGES = initPages({
    pricingHTML: sheetPricing, usersHTML: sheetUsers,
    quotesHTML:  QUOTESUI.quotesHTML, archiveHTML: QUOTESUI.archiveHTML,
    mdsHTML:     MDS.mdsHTML, cdsHTML,
    laserHTML:   LASER.laserHTML,
    laserWire:   () => LASER.laserWire(() => { if (PAGES) PAGES.refresh(); })
  });
  PAGES.showUsers(profile.role === "admin");
  PAGES.restore();

  try {
    const t = localStorage.getItem(LS + "-designtab");
    if (t === "saved" || t === "standard") DESIGN_TAB = t;
    const o = localStorage.getItem(LS + "-designsopen");
    if (o === "0" || o === "1") DESIGNS_OPEN = o === "1";
  } catch (e) {}
  recalc({ rebuild: true });
  refreshDesignList();
  renderDesignTab();
  renderDesignsBox();
}

async function boot() {
  load();
  try { const m = localStorage.getItem(LS + "-automode");
        if (m === "cheapest" || m === "fewest_passes") AUTO_MODE = m; } catch (e) {}
  try { const th = localStorage.getItem(LS + "-theme");
        if (th) document.documentElement.setAttribute("data-theme", th); } catch (e) {}

  const session = await DB.currentSession();
  if (!session) { showGate("signin"); return; }
  try {
    const profile = await DB.currentProfile();
    if (!profile || !profile.is_active) { showGate("pending"); return; }
    await enterApp(profile);
  } catch (err) { showGate("signin", err.message, true); }
}

$("signinForm").addEventListener("submit", async e => {
  e.preventDefault();
  const btn = $("signinBtn");
  btn.disabled = true; showGate("signin", "Signing in…");
  try {
    await DB.signIn($("email").value.trim(), $("password").value);
    const profile = await DB.currentProfile();
    if (!profile || !profile.is_active) { showGate("pending"); return; }
    await enterApp(profile);
  } catch (err) {
    showGate("signin", err.message || "Could not sign in.", true);
  } finally { btn.disabled = false; }
});

for (const id of ["signoutBtn", "pendingSignout"]) {
  const b = $(id);
  if (b) b.addEventListener("click", async () => { await DB.signOut(); location.reload(); });
}

boot();

/* =====================================================================
   Braid auto-configuration.

   The duty (size, pressure, temperature, service) fixes what the pipe has
   to survive; the braid and longs are then the cheapest arrangement that
   survives it. Re-solving on a duty change saves hand-tuning, but the
   result is written straight into the ordinary inputs, so every choice
   stays editable afterwards.
   ===================================================================== */
const DUTY_KEYS = ["sizeKey", "psi", "degF", "sour", "service", "years", "app"];

const pl = n => `${n} pass${n > 1 ? "es" : ""}`;

function runOptimise(announce) {
  const res = optimise({ ...I }, PRICES, { objective: AUTO_MODE });
  const was = braidSnap();
  if (res.best) {
    Object.assign(I, {
      xbraid:  res.best.inputs.xbraid,
      pitch:   res.best.inputs.pitch,
      passes:  res.best.inputs.passes,
      longs:   res.best.inputs.longs,
      longsQty:res.best.inputs.longsQty
    });
    const w = res.best.warnings.length ? ` — ${res.best.warnings.join("; ")}` : "";
    /* Say so when two passes was asked for and nothing ran in two. */
    const twoMissed = AUTO_MODE === "two_pass" && res.best.inputs.passes !== 2;
    const lead = AUTO_MODE === "fewest_passes"
      ? `Easiest: ${pl(res.best.inputs.passes)}, ${money(res.best.costPerFt)}/ft`
      : AUTO_MODE === "two_pass"
      ? `${twoMissed ? "Nothing runs in 2 passes — cheapest" : "Cheapest at 2 passes"}: `
        + `${money(res.best.costPerFt)}/ft, ${pl(res.best.inputs.passes)}`
      : `Cheapest: ${money(res.best.costPerFt)}/ft, ${pl(res.best.inputs.passes)}`;

    /* Name the trade-off only when the two objectives actually disagree, so
       the premium for an easier build is visible rather than implied. */
    const other = AUTO_MODE === "cheapest" ? res.fewestPasses : res.cheapest;
    let diff = "";
    if (other && other.inputs.passes !== res.best.inputs.passes) {
      /* Say "more" or "less" from the actual sign, not from the mode. The
         cheapest objective can legitimately land on a DEARER design than the
         fewest-passes one, because a clean design outranks a flagged one: at
         2.375in / 1500psi / 185F the one-pass 15-3 is 19c/ft cheaper but runs
         under the minimum pitch, so the search passes it over. Wording it by
         mode claimed that cheaper alternative cost more. */
      const d = other.costPerFt - res.best.costPerFt;
      const why = other.warnings.length && d < 0
        ? ` but ${other.warnings.join("; ")}` : "";
      const otherName = AUTO_MODE === "cheapest" ? "Fewest passes" : "Cheapest";
      diff = ` ${otherName} would be ${pl(other.inputs.passes)} at `
           + `${money(other.costPerFt)}/ft, ${money(Math.abs(d))}/ft `
           + `${d < 0 ? "less" : "more"}${why}.`;
    }
    OPT_NOTE = `${lead}, ${f0(res.best.burst)} psi burst${w}.${diff}`;
  } else if (res.nearest) {
    const n = res.nearest;
    Object.assign(I, {
      xbraid:  n.inputs.xbraid,
      pitch:   n.inputs.pitch,
      passes:  n.inputs.passes,
      longs:   n.inputs.longs,
      longsQty:n.inputs.longsQty
    });
    OPT_NOTE = `Nothing passes cleanly — closest shown: `
             + `${n.inputs.xbraid.replace(/ \(.*/, "")}, ${pl(n.inputs.passes)}, `
             + `pitch ${n.inputs.pitch}", ${n.inputs.longsQty} longs, `
             + `${money(n.costPerFt)}/ft, ${f0(n.burst)} psi burst. `
             + `Still short on: ${n.blockers.join("; ")}.`;
  } else {
    OPT_NOTE = "No configuration found for this duty — check the size, "
             + "pressure and temperature are a combination you make.";
  }
  /* Only offer to undo a change that happened. With auto-configure on, the
     design is usually already optimal, and an Undo that restores identical
     values is just a button that appears to do nothing. */
  OPT_UNDO = sameBraid(was, braidSnap()) ? null : was;
  if (announce) setStatus(res.best ? "Braid configured." : "Nothing passes for this duty.", !res.best);
  return res;
}

document.addEventListener("change", async e => {
  if (e.target.id !== "cdsPick") return;
  try {
    const id = e.target.value;
    if (!id) { CDS_VIEW = null; }
    else {
      const d = await DB.loadDesign(id);
      CDS_VIEW = { id, name: d.name,
        r: solve({ ...DEFAULTS, ...d.inputs, prices: PRICES,
                   priceBookName: BOOK ? BOOK.name : null }) };
    }
    if (PAGES) PAGES.refresh();
  } catch (err) { setStatus(err.message, true); }
});

document.addEventListener("change", e => {
  if (e.target.id === "autoCfg") {
    AUTO_CFG = e.target.checked;
    if (AUTO_CFG) { runOptimise(false); recalc({ rebuild: true }); }
    return;
  }
  if (e.target.id === "autoMode") {
    AUTO_MODE = e.target.value;
    try { localStorage.setItem(LS + "-automode", AUTO_MODE); } catch (err) {}
    runOptimise(false);
    recalc({ rebuild: true });
  }
});
document.addEventListener("click", e => {
  const pick = e.target.closest("[data-reel]");
  if (pick) {
    /* A reel under the bend minimum is not a choice - picking it here is how
       a 4.5in design ended up saved on a 108 hub and quoted that way. */
    if (pick.classList.contains("fail")) {
      setStatus(`That reel is under the ${MIN_BEND_D}D bend minimum for this pipe.`, true);
      return;
    }
    const [sp, hub, t] = pick.dataset.reel.split(":").map(Number);
    Object.assign(I, { reelSP: sp, reelHub: hub, reelT: t });
    recalc({ rebuild: true });
    return;
  }
});

document.addEventListener("click", e => {
  if (!e.target.closest("#optUndo")) return;
  e.preventDefault();
  if (!OPT_UNDO) return;
  Object.assign(I, OPT_UNDO);
  OPT_UNDO = null;
  OPT_NOTE = "Put back the braid you had before Optimise ran.";
  recalc({ rebuild: true });
  flashOpt("Reverted.");
});

document.addEventListener("click", e => {
  if (!e.target.closest("#optBtn")) return;
  e.preventDefault();
  const sig = () => JSON.stringify([I.xbraid, I.pitch, I.passes, I.longs, I.longsQty]);
  const before = sig();
  runOptimise(true);
  const changed = sig() !== before;
  recalc({ rebuild: true });
  /* Say something next to the button, not only in the save row at the top of
     the page. With auto-configure on the design is ALREADY optimal when this
     is pressed, so the honest answer is usually "nothing to change" - and a
     silent button reads as a broken one. renderInputs() has just replaced the
     grid, so this has to come after the rebuild. */
  flashOpt(changed ? "Braid updated." : "Already optimal — nothing to change.");
});

function flashOpt(msg) {
  const el = document.getElementById("optFlash");
  if (!el) return;
  const txt = msg + "  ";
  el.textContent = txt;
  setTimeout(() => { if (el.textContent === txt) el.textContent = ""; }, 4000);
}

/* Push the optimiser's braid choice into the controls without rebuilding the
   grid, so whichever field the user is typing in survives untouched. */
function syncBraidControls() {
  for (const key of ["xbraid", "pitch", "passes", "longs", "longsQty"]) {
    const el = document.getElementById("in_" + key);
    if (el && el !== document.activeElement) el.value = I[key];
  }
  const note = document.getElementById("d_opt");
  if (note) { note.textContent = OPT_NOTE; note.title = OPT_NOTE; }
  const row = note && note.parentElement, u = document.getElementById("optUndo");
  if (row && OPT_UNDO && !u) row.insertAdjacentHTML("beforeend", UNDO_BTN);
  else if (u && !OPT_UNDO) u.remove();
}
