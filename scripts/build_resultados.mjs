// Resultados completos de los encuentros (duales, invitationals, campeonatos) que cada universidad
// enlaza en su calendario oficial: PDF de HY-TEK (con pdftotext) y páginas HY-TEK en HTML.
// - web/data/m/<id>.json: cada encuentro con todas sus pruebas, tiempos y puestos (la app lo abre dentro).
// - web/data/encuentros.json: índice (nombre, fecha, universidades) y lista de enlaces ya leídos.
// - web/data/nadadores.json: añade las marcas de estos encuentros a las mejores marcas de cada nadador.
// Temporada actual (enlaces de calendario.json) y temporadas anteriores (calendario de cada año en su web).
// Va por partes: se para a los MAX_MIN minutos y sigue en la siguiente ejecución.
import { readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { writeFileSync, readdirSync, unlinkSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseIndex, uniqueEvents, parseEvent, normalizeMeetUrl, isDivingEvent } from "../web/parser.js";

const UA = { "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36" };
const T0 = Date.now();
const MAX_MIN = +(process.env.MAX_MIN || 40);
const SEASONS_BACK = +(process.env.SEASONS_BACK || 2);
const DEBUG = +(process.env.DEBUG || 0);
const timeUp = () => Date.now() - T0 > MAX_MIN * 60e3;
// Mantiene vivo el proceso mientras haya descargas colgadas: los temporizadores de AbortSignal.timeout no lo hacen y,
// sin esto, Node puede acabar a medias ("exit code 13") con una descarga que nunca responde.
const keepAlive = setInterval(() => {}, 1000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJSON = async (f, d) => { try { return JSON.parse(await readFile(f, "utf8")); } catch { return d; } };
async function get(url, bin = false) {
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetch(url, { headers: UA, redirect: "follow", signal: AbortSignal.timeout(30000) });
      if (r.ok) return { url: r.url, type: r.headers.get("content-type") || "", body: bin ? Buffer.from(await r.arrayBuffer()) : await r.text() };
      if (r.status === 404 || r.status === 403 || r.status === 405) return null;
    } catch {}
    await sleep(1500);
  }
  return null;
}
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length && !timeUp()) {
      const k = i++;
      try { await fn(items[k], k); } catch (e) { if (DEBUG) console.log("error", items[k]?.url, e.message); }
    }
  }));
}
const dec = (s) => s.replace(/&amp;/g, "&").replace(/&#39;|&rsquo;|&#8217;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const low = (t) => (t || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();
const iso = (mdY) => { const m = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(mdY || ""); if (!m) return ""; let [mo, d] = [+m[1], +m[2]]; if (mo > 12) [mo, d] = [d, mo]; return `${m[3]}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`; };

// ---------- PDF de HY-TEK → texto con columnas ----------
const TMP = join(tmpdir(), "res-pdf");
await mkdir(TMP, { recursive: true });
let tmpN = 0;
// Algunos PDF pierden las ligaduras "fi"/"fl" ("Butter ly", "Fair ield").
const fixLig = (t) => t.replace(/Butter\s?ly/g, "Butterfly").replace(/([A-Za-z])\s(ield|ields)\b/g, "$1f$2").replace(/\b(Of|Of)\s(icial)/g, "$1f$2").replace(/\bFinals\b/g, "Finals");
function pdfText(buf) {
  const f = join(TMP, `${tmpN++ % 64}.pdf`);
  writeFileSync(f, buf);
  let t = "";
  try { t = execFileSync("pdftotext", ["-layout", "-enc", "UTF-8", f, "-"], { maxBuffer: 64e6, timeout: 60000 }).toString("utf8"); } catch {}
  // PDF escaneado (solo imagen, sin texto): se lee con OCR (tesseract), como mucho 12 páginas y 15 PDF por ejecución.
  if (t.replace(/\s/g, "").length < 80 && ocrLeft > 0 && Date.now() - T0 < (MAX_MIN - 10) * 60e3) {
    try {
      ocrLeft--;
      const base = f.replace(/\.pdf$/, "");
      execFileSync("pdftoppm", ["-r", "220", "-gray", "-png", "-l", "6", f, base], { timeout: 60000 });
      const pages = readdirSync(TMP).filter((x) => x.startsWith(base.split("/").pop() + "-") && x.endsWith(".png")).sort();
      t = pages.map((pg) => { try { return execFileSync("tesseract", [join(TMP, pg), "-", "--psm", "6", "-c", "preserve_interword_spaces=1"], { maxBuffer: 16e6, timeout: 40000 }).toString("utf8"); } catch { return ""; } finally { try { unlinkSync(join(TMP, pg)); } catch {} } }).join("\f");
      ocrUsed++;
    } catch {}
  }
  return t;
}
let ocrLeft = +(process.env.OCR_MAX || 10), ocrUsed = 0;

const NOISE = /HY-TEK'?s MEET MANAGER|Hy-Tek'?s MEET MANAGER|MEET MANAGER \d|Site License|Licensed to|^\s*Page \d+\s*$|\bPage \d+\s*$/i;
// Convierte el texto de un PDF de resultados HY-TEK en { name, start, end, events: [ev...] } (mismo formato que parseEvent).
// Otro programa de resultados: "Event #5 - 200 Free Women" / "Name  Team  [Score]  Time" (nombre y luego apellido).
const STROKE = { free: "Freestyle", back: "Backstroke", breast: "Breaststroke", fly: "Butterfly", im: "Individual Medley", medley: "Medley", freestyle: "Freestyle", backstroke: "Backstroke", breaststroke: "Breaststroke", butterfly: "Butterfly" };
const MONS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
function parseAltMeet(text) {
  // Algunos PDF pierden el punto de los tiempos ("4:53 48" = 4:53.48).
  if ((text.match(/\d:\d\d \d\d\b/g) || []).length > 20 && (text.match(/\d:\d\d\.\d\d/g) || []).length < 5) text = text.replace(/(\b\d{1,2}:\d{2}|\b\d{2}) (\d{2})(?=\s|$|\))/gm, "$1.$2");
  const lines = text.replace(/\f/g, "\n").split(/\r?\n/);
  const top = lines.filter((l) => l.trim()).slice(0, 4).map((l) => l.trim());
  const dm = /^([A-Z][a-z]{2})[a-z]*\.? (\d{1,2}),? (\d{4})(?:\s*[-–]\s*(?:([A-Z][a-z]{2})[a-z]*\.? )?(\d{1,2}),? (\d{4}))?\s*(.*)$/;
  let name = "", start = "", end = "", unit = "Yard";
  for (let i = 0; i < top.length; i++) {
    const m = dm.exec(top[i]);
    if (!m) continue;
    name = top[i - 1] || "";
    const d = (mo, dd, yy) => `${yy}-${String(MONS[mo.toLowerCase()] || 1).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
    start = d(m[1], m[2], m[3]); end = m[5] ? d(m[4] || m[1], m[5], m[6]) : start;
    if (/met(er|re)s?\b|\bLCM\b|\bSCM\b/i.test(m[7])) unit = "Meter";
    break;
  }
  const T = /(\d{1,2}:\d{2}\.\d{2}|\d{1,3}\.\d{2}|DQ|DFS|NS|DNF|SCR|X?NT)/;
  const events = [];
  let ev = null, last = null;
  for (const raw of lines) {
    const l = raw.replace(/\s+$/, "");
    const h = /^\s*Event\s*#\s*(\d+)\s*-\s*(.+?)\s*$/i.exec(l);
    if (h) {
      const t = h[2];
      const g = /\b(Women|Girls|Female)\b/i.test(t) ? "Women" : /\b(Men|Boys|Male)\b/i.test(t) ? "Men" : "Mixed";
      const relay = /relay/i.test(t);
      const dist = /(\d{2,4})/.exec(t)?.[1];
      const st = /(freestyle|backstroke|breaststroke|butterfly|free|back|breast|fly|medley|\bim\b)/i.exec(t)?.[1]?.toLowerCase();
      const title = /diving/i.test(t) ? `${g} ${t.replace(/\b(Women|Men|Girls|Boys)\b/gi, "").trim()}` : dist && st ? `${g} ${dist} ${unit} ${relay && st === "medley" ? "Medley" : STROKE[st] || st}${relay ? " Relay" : ""}` : "";
      ev = title ? { number: +h[1], title, relay, results: [], scores: [] } : null;
      if (ev) events.push(ev);
      last = null;
      continue;
    }
    if (!ev || /^\s*Name\s{2,}/.test(l)) continue;
    const cols = l.trim().split(/\s{2,}/);
    const pl = /^(\d{1,3}|-{1,3}|\*\d{1,3}|DQ)$/.exec(cols[0])?.[1];
    const TT = new RegExp(`^${T.source}$`);
    // Columna del tiempo: la última, o la penúltima si detrás va la puntuación ("1:51.94   11").
    let ti = -1;
    if (cols.length >= 3 && TT.test(cols[cols.length - 1])) ti = cols.length - 1;
    else if (cols.length >= 4 && TT.test(cols[cols.length - 2]) && /^(\d+(\.\d+)?|-)$/.test(cols[cols.length - 1])) ti = cols.length - 2;
    if (pl && ti > 0) {
      const time = cols[ti];
      let pts = ti < cols.length - 1 ? cols[cols.length - 1].replace("-", "") : "";
      const mid = cols.slice(1, ti);
      if (!pts && mid.length >= 2 && /^(\d+(\.\d+)?|-)$/.test(mid[mid.length - 1])) pts = mid.pop().replace("-", "");
      const r = ev.relay ? { p: /^\d+$/.test(pl) ? pl : "", n: mid.join(" "), t: mid.join(" ").replace(/\s+[A-H]$/, ""), y: "", m: time, pv: "", pts, l: "", sw: [] }
        : { p: /^\d+$/.test(pl) ? pl : "", n: mid[0] || "", t: mid.slice(1).join(" "), y: "", m: time, pv: "", pts, l: "" };
      if (!ev.relay && (!r.t || /\d[:.]\d\d/.test(r.t))) continue;
      ev.results.push(r);
      last = r;
      continue;
    }
    // Relevistas: "Ellie Schrank   25.80 (25.80)".
    if (ev.relay && last?.sw && last.sw.length < 4) {
      const m = /^\s{3,}([\p{L}][\p{L}'’. -]+?)\s{2,}\d/u.exec(l);
      if (m) last.sw.push(m[1].trim());
    }
  }
  return { name, start, end, events: events.filter((e) => e.results.length) };
}
// Informe de dual de HY-TEK a dos lados ("Women FIU vs Vanderbilt": equipo local a la izquierda, visitante a la derecha,
// con "Pl Pts | Pts Pl" en medio). Cada prueba: etiqueta en la primera columna (Women / 400 / MR), nadadores de los dos
// equipos en la misma línea y, al acabar, el marcador acumulado.
function parseDualFormat(text) {
  const lines = text.replace(/\f/g, "\n").split(/\r?\n/);
  const T1 = /^x?((\d{1,2}:)?\d{1,2}\.\d{2}|DQ|DFS|NS|SCR|DNF)$/i;
  const STK = { mr: "Medley Relay", fr: "Freestyle Relay", free: "Freestyle", back: "Backstroke", breast: "Breaststroke", fly: "Butterfly", im: "IM", medley: "Medley Relay" };
  let name = "", start = "", end = "", unit = /\b(LCM|SCM|Meters?)\b/.test(text.slice(0, 3000)) ? "Meter" : "Yard";
  const dm = /(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+to\s+(\d{1,2})\/(\d{1,2})\/(\d{4}))?/;
  const events = [];
  let left = "", right = "", mid = 0, ev = null, label = [], lastL = null, lastR = null;
  const iso = (m, d, y) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const flush = () => { ev = null; label = []; lastL = lastR = null; };
  for (const raw of lines) {
    const l = raw.replace(/\s+$/, "");
    if (!l.trim()) continue;
    if (/HY-TEK/.test(l)) continue;
    if (!name && dm.test(l) && / - /.test(l)) { const m = dm.exec(l); name = l.trim().split(" - ")[0].trim(); start = iso(m[1], m[2], m[3]); end = m[4] ? iso(m[4], m[5], m[6]) : start; continue; }
    if (/^\s*(Women|Men|Girls|Boys)\s+.+\s+vs\.?\s+/i.test(l) && !/\d[:.]\d\d/.test(l)) { flush(); continue; }
    const hp = /\bPl\s+Pts\s+Pts\s+Pl\b/.exec(l);
    if (hp) { mid = hp.index + hp[0].length / 2; continue; }
    // Línea de los dos equipos (justo antes de "Pl Pts"): dos nombres separados por mucho espacio.
    const two = /^\s{4,}(\S.*?\S)\s{6,}(\S.*?)\s*$/.exec(l);
    if (two && !/\d[:.]\d\d|\bPl\b/.test(l) && !label.length) { left = two[1]; right = two[2]; continue; }
    if (!mid) continue;
    if (/^\s*\d+(\.\d)?\s+\d+(\.\d)?\s*$/.test(l) && /^\s{20,}/.test(l)) { // marcador acumulado: fin de la prueba
      const [x, y] = l.trim().split(/\s+/);
      if (ev) ev.run = [x, y, left, right];
      flush(); continue;
    }
    const toks = [...l.matchAll(/\S+(?: \S+)*/g)].map((m) => ({ s: m.index, t: m[0] }));
    if (toks[0] && toks[0].s < 11) {
      const lt = toks.shift().t;
      if (/^(Women|Men|Girls|Boys)$/i.test(lt)) { flush(); ev = { title: "", relay: false, results: [], scores: [] }; events.push(ev); }
      label.push(lt);
      if (ev && label.length === 3) {
        const g = /^(Women|Girls)/i.test(label[0]) ? "Women" : /^(Men|Boys)/i.test(label[0]) ? "Men" : "";
        const dist = /^\d{2,4}$/.test(label[1]) ? label[1] : "";
        const st = STK[label[2].toLowerCase()];
        if (g && dist && st) { ev.title = `${g} ${dist} ${unit} ${st}`; ev.relay = /Relay/.test(st); }
      }
    }
    if (!ev) continue;
    const ti = toks.findIndex((x) => T1.test(x.t) && x.s < mid), tj = toks.findIndex((x) => T1.test(x.t) && x.s > mid);
    const row = (time, nm, pl, pts, team) => ({ p: /^\d+$/.test(pl || "") && !/^(DQ|DFS|NS|SCR|DNF)$/i.test(time) ? pl : "--", n: nm, t: team, y: "", m: time, pv: "", pts: pts || "", l: "", sw: nm.includes(",") ? nm.split(/,\s*/) : [] });
    if (ti >= 0) { const nm = toks[ti - 1]?.t || ""; const after = toks.slice(ti + 1).filter((x) => x.s < mid).map((x) => x.t); lastL = row(toks[ti].t, nm, after[0], after[1], left); ev.results.push(lastL); }
    if (tj >= 0) { const nm = toks[tj + 1]?.t || ""; const before = toks.slice(0, tj).filter((x) => x.s > mid).map((x) => x.t); lastR = row(toks[tj].t, nm, before[before.length - 1], before.length > 1 ? before[before.length - 2] : "", right); ev.results.push(lastR); }
    // Relevistas en la línea siguiente (sin tiempo).
    if (ti < 0 && tj < 0) {
      const lt = toks.filter((x) => x.s < mid && /,/.test(x.t)), rt = toks.filter((x) => x.s > mid && /,/.test(x.t));
      if (lastL && lt[0]) lastL.sw.push(...lt[0].t.split(/,\s*/));
      if (lastR && rt[0]) lastR.sw.push(...rt[0].t.split(/,\s*/));
    }
  }
  // Puestos de la prueba por tiempo (el informe da el puesto de cada lado, pero se vuelve a ordenar por si acaso).
  for (const e of events) for (const r of e.results) { if (e.relay) { r.n = r.t; } else delete r.sw; }
  const pn = (r) => (/^\d+$/.test(r.p) ? +r.p : 999);
  for (const e of events) e.results.sort((a, b) => pn(a) - pn(b));
  // Resultado del dual: el marcador tras la última prueba de cada sexo.
  for (const g of ["Women", "Men"]) {
    const last = events.filter((e) => e.title.startsWith(g) && e.run).pop();
    if (!last) continue;
    const [x, y, L, R] = last.run;
    last.scores = [[L, x], [R, y]].sort((a, b) => b[1] - a[1]).map(([t, pts], i) => ({ p: i + 1, t, pts, g: g === "Women" ? "W" : "M" }));
  }
  for (const e of events) delete e.run;
  return { name, start, end, events: events.filter((e) => e.title && e.results.length >= 2) };
}
// Resultados "accesibles" (texto en tabla con cabeceras: "Event 1: Women 200 Yard Medley Relay", "Place  Swimmer  Age
// School  Seed time  Final time  Points", "Relay swimmers: 1) …", "Splits: …"). Las columnas se cortan por la cabecera.
function parseAccessible(text) {
  const lines = text.replace(/\f/g, "\n").split(/\r?\n/);
  const MON = { january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12 };
  const name = (lines.find((l) => l.trim()) || "").trim();
  let start = "";
  const dm = /\b(January|February|March|April|May|June|July|August|September|October|November|December) (\d{1,2}), (\d{4})/i.exec(text.slice(0, 600));
  if (dm) start = `${dm[3]}-${String(MON[dm[1].toLowerCase()]).padStart(2, "0")}-${String(dm[2]).padStart(2, "0")}`;
  const events = [], byTitle = new Map(), scores = [];
  let ev = null, cols = null, last = null, inScores = false;
  const cut = (l) => { const o = {}; cols.forEach((c, i) => { o[c.k] = l.slice(i ? c.s - 1 : 0, cols[i + 1] ? cols[i + 1].s - 1 : undefined).trim(); }); return o; };
  const flip = (n) => n.replace(/\s+\d{1,2}$/, "").replace(/^([^,]+),\s*(.+?)(\s+[A-Z])?$/, "$2 $1").trim();
  for (const raw of lines) {
    const l = raw.replace(/\s+$/, "");
    if (!l.trim()) continue;
    if (/^Team scores/i.test(l.trim())) { inScores = true; continue; }
    const e = /^\s*Event\s+\d+:\s*(.+?)(\s*\(continued\))?\s*$/i.exec(l);
    if (e) {
      inScores = false; cols = null; last = null;
      const t = e[1].trim();
      ev = byTitle.get(t);
      if (!ev) { ev = { title: t, relay: /relay/i.test(t), results: [], scores: [] }; byTitle.set(t, ev); events.push(ev); }
      continue;
    }
    if (/^\s*(Place|Division)\s{2,}/.test(l)) {
      cols = [...l.matchAll(/\S+(?: \S+)*/g)].map((m) => ({ s: m.index, k: m[0].toLowerCase() }));
      continue;
    }
    if (!cols) continue;
    if (inScores) { const o = cut(l); const g = /^women/i.test(o.division) ? "W" : /^men/i.test(o.division) ? "M" : ""; if (g && o.team && o.points) scores.push({ p: +o.place || 0, t: o.team, pts: o.points, g }); continue; }
    if (!ev) continue;
    const rs = /^\s*Relay swimmers:\s*(.+)$/i.exec(l);
    if (rs && last) { last.sw = rs[1].split(/;\s*/).map((x) => flip(x.replace(/^\d\)\s*/, ""))); continue; }
    const sp = /^\s*Splits:\s*(.+)$/i.exec(l);
    if (sp && last) { last.sp = sp[1].split(/,\s*/).map((x) => x.replace(/\s*\(.*\)/, "").trim()).filter(Boolean); continue; }
    const o = cut(l);
    const pl = (o.place || "").replace(/^\*/, "");
    const time = (o["final time"] || o.time || "").trim();
    if (!/^(\d{1,3}|--|-|DQ)$/i.test(pl) || !time) continue;
    const team = ev.relay ? o.team || o.school || "" : o.school || o.team || "";
    last = { p: /^\d+$/.test(pl) ? pl : "--", n: ev.relay ? team : flip(o.swimmer || o.name || ""), t: team, y: o.year || "", m: time, pv: (o["seed time"] || "").replace(/^NT$/, ""), pts: (o.points || "").replace(/^-$/, ""), l: o.relay || "", sp: [], ...(ev.relay ? { sw: [] } : {}) };
    if (!last.n) continue;
    ev.results.push(last);
  }
  // Puntos por equipo: en la última prueba de cada sexo.
  for (const g of ["W", "M"]) { const sc = scores.filter((x) => x.g === g); const le = events.filter((e) => e.results.length && (g === "W" ? /^Women/ : /^Men/).test(e.title)).pop(); if (sc.length && le) le.scores = sc; }
  return { name, start, end: start, events: events.filter((e) => e.results.length) };
}
// Calidad de lo leído: parte de los tiempos con un ritmo imposible para su prueba (0 = bien; más de 0.2 = hoja mal leída,
// casi siempre un PDF a dos columnas cuyas pruebas se han mezclado). evs: [[título, [tiempos]]].
const PACE = { Free: 0.9, Back: 1.0, Fly: 1.0, Breast: 1.1, IM: 1.0 };
const tsec = (t) => { const m = /^(?:(\d+):)?(\d+\.\d+)/.exec(String(t || "").replace(/^[xX*]/, "")); return m ? (+m[1] || 0) * 60 + +m[2] : Infinity; };
function badRatio(evs) {
  let n = 0, bad = 0;
  for (const [title, times] of evs) {
    if (/diving|dive|\bmtr\b|board/i.test(title)) continue;
    const d = /(\d{2,4})\s+(Yard|Meter|Metre|LC|SC)/i.exec(title);
    const st = /relay/i.test(title) ? (/medley/i.test(title) ? "IM" : "Free") : /individual medley|\bIM\b/i.test(title) ? "IM" : /free/i.test(title) ? "Free" : /back/i.test(title) ? "Back" : /breast/i.test(title) ? "Breast" : /butterfly|\bfly\b/i.test(title) ? "Fly" : "";
    if (!d || !st) continue;
    const cap = PACE[st] * (/meter|metre|\bLC\b|\bSC\b/i.test(title) ? 1.12 : 1);
    for (const t of times) { const x = tsec(t); if (x === Infinity) continue; n++; const pc = x / +d[1]; if (!(pc >= 0.36 && pc <= cap)) bad++; }
  }
  return n >= 20 ? bad / n : 0;
}
const meetBad = (meet) => badRatio(meet.events.map((e) => [e.title, e.results.map((r) => r.m)]));
// Hueco vertical que separa dos columnas de resultados (sin cabeceras de prueba en la misma línea): una columna de
// espacios en casi todas las líneas, con filas "puesto + Apellido, Nombre" a los dos lados.
const ROWSTART = /^\s*(\d{1,3}|---|\*\d{1,3})\s+[A-Z][A-Za-z'.-]+/;
const HEADER = /\bEvent\s+\d+\b/;
function gutterCut(ls) {
  const body = ls.filter((l) => l.trim() && !NOISE.test(l));
  if (body.length < 12) return 0;
  const W = Math.max(...body.map((l) => l.length));
  if (W < 90) return 0;
  let best = 0, bestScore = -1;
  for (let c = Math.floor(W * 0.3); c <= Math.floor(W * 0.7); c++) {
    let clear = 0, lp = 0, rp = 0;
    for (const l of body) {
      if (l.length <= c || !l.slice(c - 1, c + 1).trim()) clear++;
      const L = l.slice(0, c), R = l.slice(c + 1);
      if (ROWSTART.test(L) || HEADER.test(L)) lp++;
      if (ROWSTART.test(R) || HEADER.test(R)) rp++;
    }
    if (clear / body.length < 0.97 || lp < body.length * 0.12 || rp < body.length * 0.12) continue;
    const score = clear / body.length - Math.abs(c - W / 2) / W;
    if (score > bestScore) { bestScore = score; best = c; }
  }
  return best;
}
let splitFixed = 0, rereadBetter = 0, rereadSame = 0;
// Hoja mal leída: se prueba otra vez cortando las páginas por el hueco entre columnas; se queda la lectura mejor.
function retrySplit(meet, text, url) {
  const b0 = meetBad(meet);
  if (b0 <= 0.2) return meet;
  const m2 = parsePdfMeet(text, url, { split: true });
  const b2 = meetBad(m2), n0 = meet.events.reduce((a, e) => a + e.results.length, 0), n2 = m2.events.reduce((a, e) => a + e.results.length, 0);
  if (DEBUG) console.log("DOS-COLUMNAS", url, "raros antes", Math.round(b0 * 100) + "%", "después", Math.round(b2 * 100) + "%", "filas", n0, "→", n2);
  if (b2 < b0 - 0.05 && n2 >= n0 * 0.7) { splitFixed++; return m2; }
  return meet;
}
function parsePdfMeet(text, url, opts = {}) {
  // Cabeceras sin espacios al sacar el texto del PDF: "Event1Women400YardMedleyRelay" → "Event 1 Women 400 Yard Medley Relay".
  // Algunos PDF usan caracteres de control en lugar de espacios.
  text = text.replace(/[\x01-\x08\x0B\x0E-\x1F\u00A0]/g, " ");
  text = text.replace(/\b(Seed|Finals|Prelims?|Swim-?off)Time\b/g, "$1 Time").replace(/^(\s*\(?)Event\s*(\d+)\s*((?:Women|Men|Girls|Boys|Mixed)\S*.*)$/gm, (m, a, n, rest) => /\s{2,}\S/.test(rest.trim()) && !/^(Women|Men|Girls|Boys|Mixed)\d/.test(rest) ? m : `${a}Event ${n} ${rest.replace(/([a-z])([A-Z0-9])/g, "$1 $2").replace(/(\d)([A-Za-z])/g, "$1 $2").replace(/\s+/g, " ").trim()}`);
  if (/^\s*Event\s+\d+:\s*(Women|Men|Girls|Boys|Mixed)\b/m.test(text) && /^\s*Place\s{2,}(Swimmer|Team)\b/m.test(text)) { const ac = parseAccessible(text); if (ac.events.length) return ac; }
  if (/HY-TEK/.test(text.slice(0, 3000)) && /\bPl\s+Pts\s+Pts\s+Pl\b/.test(text)) { const du = parseDualFormat(text); if (du.events.length) return du; }
  if (/^\s*Event\s*#\s*\d+\s*-\s*\d/m.test(text) && !/^\s*\(?Event\s+\d+\s+(Women|Men|Girls|Boys)/m.test(text)) { const alt = parseAltMeet(text); if (alt.events.length) return alt; }
  // Programas, psych sheets y horarios no son resultados (llevan marcas de inscripción).
  const kind = /Meet Program|Psych Sheet|Heat Sheet|Session Report|Entry List|Entries -|Timeline|Order of Events/i.exec(text.slice(0, 3000));
  if (kind && !/^\s*(Results|Final Results|Meet Results)(\s*-.*)?\s*$/m.test(text.slice(0, 3000))) return { name: "", start: "", end: "", events: [], why: kind[0] };
  // Dos columnas de pruebas en la misma línea: no se puede leer bien.
  // PDF a dos columnas: se corta cada página por la columna donde empieza la segunda prueba y se lee primero la izquierda.
  const TWO = /^(.*?(?:(?:Event|#)\s*\d+\s+)?(?:Women|Men|Girls|Boys|Mixed)\s+\d+\s+(?:Yard|Meter|LC|SC)\b.{5,}?\s{3,})\(?(?:(?:Event|#)\s*\d+\s+)?(?:Women|Men|Girls|Boys|Mixed)\s+\d+\s+(?:Yard|Meter|LC|SC)\b/i;
  const pages = text.split("\f").map((page) => {
    const ls = page.split(/\r?\n/);
    const cuts = ls.map((l) => TWO.exec(l)?.[1].length).filter(Boolean);
    if (!cuts.length && opts.split) { const g = gutterCut(ls); if (g) cuts.push(g); }
    if (!cuts.length) return page;
    const cut = Math.min(...cuts);
    // Las líneas de cabecera (nombre del encuentro, página) van enteras en la izquierda.
    const left = [], right = [];
    for (const l of ls) {
      if (NOISE.test(l) || /\s-\s\d{1,2}\/\d{1,2}\/\d{4}/.test(l)) { left.push(l); continue; }
      left.push(l.slice(0, cut));
      right.push(l.slice(cut));
    }
    return [...left, ...right].join("\n");
  });
  let name = "", start = "", end = "";
  const lines = [];
  for (const page of pages) {
    const ls = page.split(/\r?\n/);
    const nonEmpty = ls.filter((l) => l.trim());
    const indent = Math.min(...nonEmpty.map((l) => l.match(/^ */)[0].length), 99);
    let head = 0;
    for (const raw of ls) {
      const l = raw.slice(Math.min(indent, raw.match(/^ */)[0].length)).replace(/\s+$/, "");
      const s = l.trim();
      if (!s) continue;
      if (NOISE.test(s)) { head = 1; continue; }
      // Cabecera de cada página: "Nombre del encuentro - 10/14/2026" y "Results".
      if (head < 4 && !/^\(?Event\s+\d+/i.test(s)) {
        const m = /^(.*?)\s+-\s+(\d{1,2}\/\d{1,2}\/\d{4})(?:\s+to\s+(\d{1,2}\/\d{1,2}\/\d{4}))?\s*$/.exec(s);
        if (m) { if (!name) { name = m[1].trim(); start = iso(m[2]); end = iso(m[3]) || start; } head++; continue; }
        if (/^(Results|Results - .*|Meet Results|Final Results|Dual Meet Results|Team Scores?)$/i.test(s) && head) { head++; continue; }
      }
      head = 4;
      lines.push(l);
    }
  }
  // Pruebas: "Event 1  Women 200 Yard Medley Relay" (en páginas siguientes "(Event 1  ...)").
  const blocks = new Map();
  const order = [];
  let cur = null;
  const tail = [];
  let synth = 900;
  for (const l0 of lines) {
    // Pruebas sin número ("Women 50 Yard Freestyle" a secas): se les pone uno.
    const l = /^\s*(?:Women|Men|Girls|Boys|Mixed)\s+\d+\s+(?:Yard|Meter|LC Meter|SC Meter)\s+[A-Za-z ]+$/.test(l0) && !/\d[:.]\d\d/.test(l0) ? `Event ${synth++} ${l0.trim()}` : l0;
    const m = /^\s*\(?\s*(?:#|Event)\s*(\d+)\s+(.*?)\)?\s*$/.exec(l);
    if (m && /yard|meter|metre|relay|diving|free|back|breast|fly|medley|IM\b/i.test(m[2]) && m[2].length < 80) {
      const key = m[1] + "|" + m[2].replace(/\s+/g, " ").toLowerCase();
      cur = blocks.get(key);
      if (!cur) { cur = { head: `Event ${m[1]} ${m[2].replace(/\s+/g, " ")}`, lines: [] }; blocks.set(key, cur); order.push(cur); }
      continue;
    }
    if (/Team Scores|Team Rankings|Combined Team|Scores\s*-|^\s*Scores\s*$/i.test(l)) cur = { lines: tail, head: "" };
    // Los PDF dejan sangría delante del puesto ("    1 Donlon, Claire"): se quita para que lo entienda el lector HY-TEK.
    if (cur) cur.lines.push(l.replace(/^\s+(?=(?:\d{1,3}|-{2,3}|\*\d{1,3})\s+[A-Za-z'])/, "").replace(/^-{3}(?=\s)/, "--"));
  }
  const events = [];
  for (const b of order) {
    const ev = parseEvent([b.head, ...b.lines].join("\n"), url);
    if (ev.title && (ev.results.length || /diving/i.test(ev.title))) events.push(ev);
  }
  // Clasificación final por equipos (al final del PDF).
  if (tail.length && events.length) {
    const ev = parseEvent(["Event 999 Team Scores", "Name  Team  Finals Time", ...tail].join("\n"), url);
    const scores = [...ev.scores];
    // Formato dual: "Bryant University   156   Fairfield University   104".
    if (!scores.length) {
      let g = "";
      for (const l of tail) {
        if (/women|female|girls/i.test(l) && !/\d{2,}/.test(l)) g = "W";
        else if (/\bmen\b|male|boys/i.test(l) && !/\d{2,}/.test(l)) g = "M";
        const ms = [...l.matchAll(/([A-Za-z][A-Za-z.'&()\- ]{2,}?)\s{1,}(\d{1,4}(?:\.\d)?)(?=\s{2,}|\s*$)/g)];
        if (ms.length >= 2) ms.map((x) => ({ t: x[1].trim(), pts: x[2] })).sort((a, b) => b.pts - a.pts).forEach((x, i) => scores.push({ p: i + 1, t: x.t, pts: x.pts, ...(g ? { g } : {}) }));
      }
    }
    if (scores.length) events[events.length - 1].scores = scores;
  }
  return { name, start, end, events };
}

// ---------- Página HY-TEK (HTML) → mismo formato ----------
async function parseHtmlMeet(url) {
  const idx = await get(normalizeMeetUrl(url));
  if (!idx) return null;
  const meet = parseIndex(idx.body, normalizeMeetUrl(url));
  const evs = uniqueEvents(meet);
  if (!evs.length) return null;
  const events = [];
  for (const e of evs) {
    const h = await get(e.url);
    if (!h) continue;
    const ev = parseEvent(h.body, e.url);
    if (ev.title && ev.results.length) events.push(ev);
  }
  return { name: meet.name, start: meet.start || "", end: meet.end || meet.start || "", events };
}

// ---------- Entradas ----------
const cal = await readJSON("web/data/calendario.json", { cal: {}, src: {} });
const archivo = await readJSON("web/data/archivo.json", { meets: [] });
const plant = (await readJSON("web/data/plantillas.json", { plant: {} })).plant;
const idx = await readJSON("web/data/encuentros.json", { v: 1, meets: [], done: {} });
const done = process.env.FRESH ? {} : idx.done || {};
// Nueva versión del lector: se vuelve a leer todo (y se quitan de los nadadores las marcas de la versión anterior).
const VER = 6;
const RESET = idx.v !== VER;
if (RESET) { for (const k of Object.keys(done)) delete done[k]; idx.meets = []; idx.pastDone = []; }
// "Loyola (MD) vs NCAA Division I Championships" → el nombre es el del campeonato, no un dual.
const EVENTY = /\b(championships?|invitational|invite|classic|open|ncaa|nationals?|conference|cup|relays|shootout|showdown|frosh)\b/i;
const RENAME = /^(.+?) vs (.*\b(championships?|invitational|invite|classic|open|ncaa|nationals?|conference|cup|relays|shootout|showdown)\b.*)$/i;
// Documento de otro año puesto con la fecha de esta competición (p. ej. resultados de 2019 enlazados desde la portada):
// el año de la carpeta del enlace no cuadra con la temporada de la fecha. Se quita y no se vuelve a leer.
const wrongYear = (url, d) => {
  const y = +(/\/(20\d\d)\//.exec(url || "")?.[1] || 0), dy = +(d || "").slice(0, 4), mo = +(d || "").slice(5, 7);
  if (!y || !dy) return false;
  const season = mo >= 8 ? dy : dy - 1; // temporada que empieza en agosto
  return y < season; // un documento subido después (archivo de temporadas pasadas) sí vale
};
{
  let gone = 0;
  idx.meets = (idx.meets || []).filter((m) => { if (!wrongYear(m.src, m.d)) return true; done[m.src] = 0; gone++; rm(`web/data/m/${m.id.slice(2)}.json`, { force: true }).catch(() => {}); return false; });
  console.log("competiciones con documentos de otro año, quitadas:", gone);
}
let renamed = 0;
for (const m of idx.meets || []) {
  const r = RENAME.exec(m.n);
  if (!r || !m.u.some((u) => r[1] === u)) continue;
  m.n = r[2];
  const f = `web/data/m/${m.id.slice(2)}.json`;
  const d = await readJSON(f, null);
  if (d) { d.n = m.n; await writeFile(f, JSON.stringify(d)); }
  renamed++;
}
const meetsById = new Map((idx.meets || []).map((m) => [m.id, m]));
if (RESET) await rm("web/data/m", { recursive: true, force: true });
const inArchive = new Set(archivo.meets.map((m) => m.url.split("#")[0]));
const skipHost = /swimcloud\.com|active\.com|meetmobile|usaswimming\.org|swimmingworld|swimswam\.com|youtube|facebook|twitter|instagram|flickr|smugmug/i;
const isPdf = (u) => /\.pdf($|\?)/i.test(u);
const isHy = (u) => /sidearmstats|evtindex\.htm|\/index\.htm$|lastevt\.htm/i.test(u);
// Resultados de HY-TEK guardados como página de texto (Sidearm /documents/...htm, .txt).
const isTxt = (u) => (/\/documents\/.*\.html?($|\?)/i.test(u) || /\.txt($|\?)/i.test(u)) && !isHy(u);
// Páginas "portada" de una competición (p. ej. besmarttinc.com/.../choice.htm) que enlazan a los resultados.
const landing = [];

const y = new Date().getUTCFullYear();
const seasonY = new Date().getUTCMonth() >= 7 ? y : y - 1; // 2026 = temporada 2026-27
const label = (sy) => `${sy}-${String(sy + 1).slice(2)}`;
const cand = [];
const add = (u, uni, g, d, o, season) => {
  if (!u || skipHost.test(u) || done[u] !== undefined || wrongYear(u, d)) return;
  if (!isPdf(u) && !isHy(u) && !isTxt(u)) { if (/^https?:\/\//i.test(u) && !landing.some((x) => x.url === u)) landing.push({ url: u, uni, g, d, o, season }); return; }
  if (isHy(u) && inArchive.has(normalizeMeetUrl(u))) return; // ya se abre en directo desde el archivo
  if (cand.some((c) => c.url === u)) return;
  cand.push({ url: u, uni, g, d, o, season });
};
for (const [uni, games] of Object.entries(cal.cal || {})) for (const g of games) { add(g.res, uni, g.g || "", g.d, g.o, label(seasonY)); if (g.live && g.live !== g.res) add(g.live, uni, g.g || "", g.d, g.o, label(seasonY)); }
// Portadas de competiciones recientes (45 días): se buscan dentro los PDF, páginas HY-TEK o textos de resultados.
{
  const lim = new Date(Date.now() - 45 * 864e5).toISOString().slice(0, 10);
  const todo = landing.filter((t) => !t.d || t.d >= lim);
  let found = 0;
  await pool(todo, 6, async (t) => {
    const r = await get(t.url);
    if (!r) return;
    const body = String(r.body);
    for (const m of body.matchAll(/href="([^"]+)"/gi)) {
      let href; try { href = new URL(m[1].replace(/&amp;/g, "&"), r.url).href; } catch { continue; }
      if (href === t.url || skipHost.test(href) || wrongYear(href, t.d)) continue;
      const file = href.split("/").pop().toLowerCase();
      const ok = (isPdf(href) && /result|final|score|prelim|session|day|complete/i.test(file) && !/psych|heat|timeline|info|team|entr|program|order|warm|roster/i.test(file)) || isHy(href) || (isTxt(href) && /result/i.test(file));
      if (ok) { const n0 = cand.length; add(href, t.uni, t.g, t.d, t.o, t.season); if (cand.length > n0) found++; }
    }
  });
  console.log("portadas de competiciones leídas:", todo.length, "· enlaces de resultados en ellas:", found);
}
console.log("enlaces de esta temporada por leer:", cand.length);
// Crónicas de la universidad: suelen enlazar los PDF de todos los días (el calendario solo enlaza uno).
{
  const recapDone = new Set(idx.recapDone || []);
  const lim = new Date(Date.now() - 45 * 864e5).toISOString().slice(0, 10);
  const fresh = new Date(Date.now() - 6 * 864e5).toISOString().slice(0, 10);
  const todayISO = new Date().toISOString().slice(0, 10);
  const todo = [];
  for (const [uni, games] of Object.entries(cal.cal || {})) for (const g of games) if (g.recap && g.d >= lim && g.d <= todayISO && (!recapDone.has(g.recap) || g.d >= fresh) && !todo.some((t) => t.url === g.recap)) todo.push({ url: g.recap, uni, g: g.g || "", d: g.d, o: g.o });
  let found = 0;
  await pool(todo, 8, async (t) => {
    const r = await get(t.url);
    if (!r) return;
    const art = (/<article[\s\S]*?<\/article>/i.exec(r.body) || /<main[\s\S]*?<\/main>/i.exec(r.body) || [r.body])[0];
    for (const m of art.matchAll(/href="([^"]+)"/gi)) {
      let href; try { href = new URL(m[1].replace(/&amp;/g, "&"), r.url).href; } catch { continue; }
      if ((isPdf(href) && (/\/documents\//i.test(href) || /result|final|score|prelim|day|session/i.test(href.split("/").pop())) && !/roster|program|heat|psych|schedule|order|entries|media|guide|ticket|parking|policy|bag/i.test(href)) || (isHy(href) && !inArchive.has(normalizeMeetUrl(href)))) { const n = cand.length; add(href, t.uni, t.g, t.d, t.o, label(seasonY)); if (cand.length > n) found++; }
    }
    recapDone.add(t.url);
  });
  idx.recapDone = [...recapDone].slice(-6000);
  console.log("crónicas leídas:", todo.length, "· documentos nuevos en ellas:", found);
}

// Temporadas anteriores: calendario de cada año en la web de la universidad (Sidearm: /schedule/2025-26).
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
function pastGames(html, base, sy) {
  const out = [];
  for (const b of html.split(/<(?:li|div)[^>]+class="sidearm-schedule-game(?=[\s"])/i).slice(1)) {
    const opp = dec(/sidearm-schedule-game-opponent-name[^>]*>([\s\S]*?)<\/div>/i.exec(b)?.[1] || "");
    const aria = /aria-label="[^"]*? on ([A-Z][a-z]+ \d{1,2}, \d{4})/i.exec(b)?.[1] || "";
    let d = aria ? new Date(aria + " UTC").toISOString().slice(0, 10) : "";
    if (!d) {
      const m = /sidearm-schedule-game-opponent-date[^>]*>\s*(?:<[^>]+>\s*)*([A-Z][a-z]{2})[a-z]*\.? (\d{1,2})/.exec(b);
      if (m && MON[m[1].toLowerCase()]) { const mo = MON[m[1].toLowerCase()]; d = `${mo >= 8 ? sy : sy + 1}-${String(mo).padStart(2, "0")}-${m[2].padStart(2, "0")}`; }
    }
    for (const m of b.matchAll(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
      let href;
      try { href = new URL(m[1].replace(/&amp;/g, "&"), base).href; } catch { continue; }
      if (isPdf(href) || (/results/i.test(dec(m[2])) && isHy(href))) out.push({ href, d, o: opp });
    }
  }
  return out;
}
const pastTodo = [];
for (const [uni, list] of Object.entries(cal.src || {})) for (const e of list) {
  const [g, url] = [e.split("|")[0], e.slice(e.indexOf("|") + 1)];
  for (let k = 1; k <= SEASONS_BACK; k++) pastTodo.push({ uni, g, url: url.replace(/\/schedule.*$/, "/schedule/" + label(seasonY - k)), sy: seasonY - k });
}
const pastDone = new Set(idx.pastDone || []);
const pastList = pastTodo.filter((p) => !pastDone.has(p.url));
await pool(pastList, 8, async (p) => {
  const r = await get(p.url);
  if (!r) return;
  if (!r.url.includes(label(p.sy))) { pastDone.add(p.url); return; } // la web no tiene ese año
  for (const x of pastGames(r.body, r.url, p.sy)) add(x.href, p.uni, p.g, x.d, x.o, label(p.sy));
  pastDone.add(p.url);
});
// Universidad de un enlace sin calendario: por el dominio de su web de deportes.
const hostUni = {};
for (const [uni, list] of Object.entries(cal.src || {})) for (const e of list) { const h = /https?:\/\/([^/]+)/.exec(e)?.[1]; if (h) hostUni[h] = uni; }
const uniOf = (u) => hostUni[/https?:\/\/([^/]+)/.exec(u)?.[1]] || "";
const seasonOf = (d) => { const [yy, mm] = (d || "").split("-").map(Number); return yy ? label(mm >= 8 ? yy : yy - 1) : ""; };
// Hojas guardadas que salieron mal leídas (más de 1 de cada 5 tiempos imposibles): se vuelven a leer una vez por versión
// del lector, como mucho REREAD_MAX por ejecución. Si la nueva lectura no es claramente mejor, se queda la de antes.
const PARSER_V = 3;
idx.rr ||= {};
const badOld = new Map();
if (!process.env.URLS) {
  const cur = seasonOf(new Date().toISOString().slice(0, 10)), prevS = seasonOf(new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10));
  let marked = 0;
  for (const m of meetsById.values()) {
    if ((m.s !== cur && m.s !== prevS) || !m.src || idx.rr[m.src] === PARSER_V || badOld.size >= +(process.env.REREAD_MAX || 400)) continue;
    const x = await readJSON(`web/data/m/${m.id.slice(2)}.json`, null);
    if (!x?.ev || x.alias) continue;
    const r = badRatio(x.ev.map((e) => [e.ti, e.res.map((z) => z[4])]));
    if (r > 0.2 && !x.q) { x.q = Math.round(r * 100); await writeFile(`web/data/m/${m.id.slice(2)}.json`, JSON.stringify(x)); marked++; }
    if (r <= 0.2) continue;
    badOld.set(m.src, { id: m.id, r });
    if (done[m.src] === m.id) delete done[m.src];
    if (!cand.some((c) => c.url === m.src)) cand.push({ url: m.src, uni: m.u[0] || "", g: "", d: m.d, o: "", season: m.s });
  }
  console.log("hojas mal leídas que se vuelven a leer:", badOld.size, "· marcadas como dudosas:", marked);
}
// Volver a leer los documentos que antes no dieron resultados (tras mejorar el lector).
if (process.env.RETRY_EMPTY) for (const [u, v] of Object.entries(done)) if (v === 0 && !cand.some((c) => c.url === u)) { delete done[u]; cand.push({ url: u, uni: uniOf(u), g: "", d: "", o: "", season: "" }); }
// Prueba con enlaces concretos (no guarda).
// Enlaces añadidos a mano (input "anadir"): "url" o "url|universidad", separados por espacios. Se leen y se guardan.
if (process.env.ANADIR) for (const tok of process.env.ANADIR.split(/\s+/).filter(Boolean)) { const [u, uni = ""] = tok.split("|"); delete done[u]; const i = cand.findIndex((c) => c.url === u); if (i >= 0) cand.splice(i, 1); cand.unshift({ url: u, uni: uni.replace(/_/g, " "), g: "", d: "", o: "", season: "" }); }
if (process.env.URLS) { cand.length = 0; for (const u of process.env.URLS.split(/\s+/).filter(Boolean)) cand.push({ url: u, uni: "", g: "", d: "", o: "", season: "" }); }
console.log("calendarios de años anteriores leídos:", pastDone.size, "de", pastTodo.length, "· enlaces por leer en total:", cand.length);

// ---------- Descarga y lectura ----------
const sigOf = (m) => {
  const ev = m.events.find((e) => !e.relay && e.results.length >= 2) || m.events[0];
  return [m.start, ev.title, ...ev.results.slice(0, 3).map((r) => low(r.n) + r.m)].join("|");
};
const compact = (ev) => ({
  no: ev.number, ti: ev.title, ...(ev.relay ? { r: 1 } : {}),
  res: ev.results.map((r) => [r.p, r.n, r.t, r.y || "", r.m, r.pv || "", r.pts || "", r.l || "", ...(r.sw?.length ? [r.sw] : [])]),
  ...(ev.scores.length ? { sc: ev.scores.map((s) => [s.p, s.t, s.pts, s.g || ""]) } : {}),
});
await mkdir("web/data/m", { recursive: true });
let ok = 0, empty = 0, fail = 0, samples = 0;
const dbg = { np: 0, pe: 0 };
const whyC = {};
const newMeets = [];
await pool(cand, 6, async (c) => {
  let meet = null;
  if (isPdf(c.url)) {
    let r = await get(c.url, true);
    // Sidearm: /documents/...pdf es una página que enseña el PDF; el archivo real está en su CDN.
    if (r && /html/i.test(r.type)) {
      const html = r.body.toString("utf8");
      const links = [...html.matchAll(/(?:https?:)?\/\/[^"'\s<>()]+?\.pdf(?:\?[^"'\s<>]*)?/gi)].map((m) => (m[0].startsWith("//") ? "https:" + m[0] : m[0]).replace(/&amp;/g, "&"));
      const file = c.url.split("/").pop().split("?")[0].toLowerCase();
      const best = links.find((l) => l.toLowerCase().includes(file) && l !== c.url) || links.find((l) => /cloudfront|sidearm/i.test(l) && l !== c.url);
      if (best) r = await get(best, true);
      else if (DEBUG && dbg.np < 6) console.log("SIN-ENLACE-PDF", c.url, (html.match(/[^"'\s]*documents[^"'\s]*/g) || []).slice(0, 8).join(" "));
    }
    if (!r) { if (DEBUG && fail < 4) console.log("FALLO", c.url); fail++; return; }
    if (!/pdf/i.test(r.type) && r.body.slice(0, 4).toString() !== "%PDF") { if (DEBUG && dbg.np++ < 6) console.log("NO-PDF", c.url, "→", r.url, r.type, r.body.slice(0, 200).toString().replace(/\s+/g, " ")); done[c.url] = 0; empty++; return; }
    const text = fixLig(pdfText(r.body));
    if (DEBUG > 1 && samples < 3 && text) { samples++; console.log("=== MUESTRA", c.url, "\n" + text.split("\n").slice(0, 70).join("\n")); }
    meet = retrySplit(parsePdfMeet(text, c.url), text, c.url);
    if (DEBUG) meet.text = text;
  } else if (isTxt(c.url)) {
    const r = await get(c.url);
    if (!r) { fail++; return; }
    const pre = /<pre[^>]*>([\s\S]*?)<\/pre>/i.exec(String(r.body));
    const text = String(pre ? pre[1] : r.body).replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"');
    meet = retrySplit(parsePdfMeet(text, c.url), text, c.url);
  } else {
    meet = await parseHtmlMeet(c.url);
    if (!meet) { fail++; return; }
  }
  const swims = meet.events.reduce((a, e) => a + e.results.length, 0);
  if (!meet.events.length || swims < 4) { whyC[meet.why || (meet.events.length ? "pocas filas" : "sin pruebas")] = (whyC[meet.why || (meet.events.length ? "pocas filas" : "sin pruebas")] || 0) + 1; if (DEBUG && dbg.pe++ < 6) console.log("SIN-PRUEBAS", c.url, meet.events.length, swims, "\n" + (meet.text || "").split("\n").slice(0, process.env.URLS ? (cand.length === 1 ? 260 : 90) : 25).join("\n")); done[c.url] = 0; empty++; return; }
  meet.start ||= c.d || "";
  meet.end ||= meet.start;
  meet.name = (meet.name || "").replace(/(\s+-\s+copied)+$/i, "").trim();
  if (!meet.name || meet.name.length < 4 || /^(results?|dual meet)$/i.test(meet.name)) meet.name = !c.o ? (decodeURIComponent(c.url.split("/").pop().replace(/\.pdf.*$/i, "")).replace(/[_+]+/g, " ").replace(/\b(results?|scores?|final)\b/gi, "").replace(/\s+/g, " ").trim() || c.uni) : EVENTY.test(c.o) ? c.o : `${c.uni} ${/^(at|vs)\b/i.test(c.o) ? "" : "vs "}${c.o}`.replace(/\s+/g, " ");
  const q = meetBad(meet);
  // Relectura de una hoja que antes salió mal: solo se cambia si ahora sale claramente mejor.
  const old = badOld.get(c.url);
  if (old) {
    idx.rr[c.url] = PARSER_V;
    if (q >= old.r - 0.05) { done[c.url] = old.id; rereadSame++; return; }
    meetsById.delete(old.id);
    await rm(`web/data/m/${old.id.slice(2)}.json`, { force: true }).catch(() => {});
    rereadBetter++;
  }
  const id = "r:" + createHash("sha1").update(sigOf(meet)).digest("hex").slice(0, 12);
  done[c.url] = id;
  const prev = meetsById.get(id);
  if (prev) {
    if (c.uni && !prev.u.includes(c.uni)) { prev.u.push(c.uni); const f = `web/data/m/${id.slice(2)}.json`; const x = await readJSON(f, null); if (x && !x.alias) { x.u = prev.u; await writeFile(f, JSON.stringify(x)); } }
    return;
  }
  const entry = { id, n: meet.name.slice(0, 120), d: meet.start, e: meet.end, u: [c.uni].filter(Boolean), s: c.season || seasonOf(meet.start), src: c.url, ev: meet.events.length };
  meetsById.set(id, entry);
  newMeets.push({ entry, meet });
  await writeFile(`web/data/m/${id.slice(2)}.json`, JSON.stringify({ n: entry.n, d: entry.d, e: entry.e, u: entry.u, src: c.url, ...(q > 0.2 ? { q: Math.round(q * 100) } : {}), ev: meet.events.filter((e) => !isDivingEvent(e.title)).map(compact) }));
  ok++;
});
console.log("motivos sin resultados:", JSON.stringify(whyC));
console.log("PDF escaneados leídos con OCR:", ocrUsed);
console.log("PDF a dos columnas arreglados por el hueco entre columnas:", splitFixed, "· hojas mal leídas releídas mejor:", rereadBetter, "· igual o peor (se queda la anterior):", rereadSame);
console.log("leídos ahora:", ok, "sin resultados:", empty, "fallos:", fail, "· encuentros guardados:", meetsById.size, "· minutos:", ((Date.now() - T0) / 60e3).toFixed(1));

// ---------- Mejores marcas ----------
const secs = (t) => { const m = /^(?:(\d+):)?(\d+\.\d+)/.exec((t || "").replace(/^[xX*]/, "")); return m ? (+m[1] || 0) * 60 + +m[2] : Infinity; };
const short = (title) => title.replace(/^(Women|Men|Girls|Boys|Mixed)\s+/i, "").replace(/\s+Yard\s+/i, " Y ").replace(/\s+LC\s+Meter\s+|\s+SC\s+Meter\s+|\s+Meter\s+/i, " M ").replace(/Freestyle/i, "Free").replace(/Backstroke/i, "Back").replace(/Breaststroke/i, "Breast").replace(/Butterfly/i, "Fly").replace(/Individual Medley/i, "IM").replace(/\s+(Time Trial|Swim-?off|Prelims|Finals|Consolation|Bonus)\b.*$/i, "").trim();
const sexOf = (t) => (/women|girls/i.test(t) ? "W" : /\bmen\b|boys/i.test(t) ? "M" : "");
const sw = await readJSON("web/data/nadadores.json", { v: 2, swimmers: [], done: [] });
const keyOf = (n, t) => (n + "|" + t).toLowerCase().replace(/\s+/g, " ");
if (RESET) {
  sw.mi = {};
  sw.swimmers = sw.swimmers.map((s) => ({ ...s, b: Object.fromEntries(Object.entries(s.b).filter(([, v]) => !String(v[2] || "").startsWith("r:"))), m: s.m.filter((x) => !x.startsWith("r:")) })).filter((s) => Object.keys(s.b).length || s.m.length);
}
const map = new Map(sw.swimmers.map((s) => [keyOf(s.n, s.t), s]));
// Nadadores actuales (plantillas): los de temporadas pasadas solo se añaden si siguen en una plantilla.
const current = new Set();
for (const p of Object.values(plant)) for (const list of Object.values(p)) for (const e of list) {
  const tk = low(Array.isArray(e) ? e[0] : e).split(" ");
  if (tk.length >= 2) current.add(tk[tk.length - 1] + "|" + tk[0].slice(0, 3));
}
const mi = sw.mi || {};
for (const m of meetsById.values()) if (mi[m.id]) mi[m.id][0] = m.n;
console.log("renombrados:", renamed);
let marks = 0;
for (const { entry, meet } of newMeets) {
  const past = entry.s !== label(seasonY);
  mi[entry.id] = [entry.n, entry.d];
  for (const ev of meet.events) {
    if (ev.relay || /diving/i.test(ev.title)) continue;
    const evn = short(ev.title);
    const em = /^(\d+) ([YM]) (Free|Back|Breast|Fly|IM)$/.exec(evn);
    if (!em) continue;
    const dist = +em[1];
    for (const r of ev.results) {
      if (!r.n || !r.t || r.t.length < 2 || /\d[:.]\d\d/.test(r.t) || !r.m || secs(r.m) === Infinity || !/^[\p{L}][\p{L}'’.,\- ]+$/u.test(r.n.trim()) || /^[A-Z0-9-]+$/.test(r.n.trim())) continue;
      // Ritmo imposible (segundos por yarda/metro): error de lectura.
      const pc = secs(r.m) / dist;
      if (pc < 0.36 || pc > 1.4) continue;
      const name = (r.n.includes(",") ? r.n.split(",").map((x) => x.trim()).filter(Boolean).reverse().join(" ") : r.n).replace(/\s+/g, " ").trim().replace(/\s+[A-Z]\.?(?=\s)/g, "");
      const tk = low(name).split(" ");
      if (tk.length < 2) continue;
      const k = keyOf(name, r.t);
      let s = map.get(k);
      if (!s) {
        const last = r.n.includes(",") ? low(r.n.split(",")[0]).split(" ").pop() : tk[tk.length - 1];
        if (past && !current.has(last + "|" + tk[0].slice(0, 3))) continue;
        s = { n: name, t: r.t, g: sexOf(ev.title), y: "", b: {}, m: [] };
        if (r.n.includes(",")) s.l = r.n.split(",")[0].trim();
        map.set(k, s);
      }
      if (!past && r.y && /^(FR|SO|JR|SR|5Y|GR)$/i.test(r.y)) s.y = r.y.toUpperCase();
      const t = r.m.replace(/^[xX*]/, "").replace(/[A-Za-z!#$&*@^]+$/, "");
      if (!s.b[evn] || secs(t) < secs(s.b[evn][0])) { s.b[evn] = [t, entry.n, entry.id]; marks++; }
      if (!s.m.includes(entry.id)) s.m.push(entry.id);
    }
  }
}
// Las competiciones de cada nadador, de la más antigua a la más reciente (se muestran las últimas).
const dateOfM = (x) => (mi[x] ? mi[x][1] : (archivo.meets.find((a) => a.name === x)?.start || "")) || "";
const slim = (b) => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v[2] && mi[v[2]] ? [v[0], "", v[2]] : v]));
const list = [...map.values()].map(({ y: yy, ...s }) => ({ ...s, ...(yy ? { y: yy } : {}), b: slim(s.b), m: s.m.slice().sort((a, b) => dateOfM(a).localeCompare(dateOfM(b))).slice(-12) }));
list.sort((a, b) => a.n.localeCompare(b.n));
await writeFile("web/data/nadadores.json", JSON.stringify({ ...sw, swimmers: list, mi }));
// ---------- Unir documentos de la misma competición ----------
// Cada día o sesión suele publicarse en un PDF aparte ("Day 1", "Day 2"…): se juntan en una sola competición.
// Las piezas se quedan como {alias: id} para que los enlaces antiguos sigan funcionando.
{
  const baseOf = (n) => n.toLowerCase().replace(/\b(day|session|sesion|night|part)\s*#?\s*\d+\b|\b(prelims?|finals?|timed finals|results?|scores?|saturday|friday|thursday|wednesday|sunday|monday|tuesday|morning|evening|am|pm)\b|[-–:|()#]/g, " ").replace(/\s+/g, " ").trim();
  const byBase = new Map();
  for (const m of meetsById.values()) { const k = baseOf(m.n); if (k.length < 8) continue; if (!byBase.has(k)) byBase.set(k, []); byBase.get(k).push(m); }
  let groups = 0, pieces = 0;
  for (const list of byBase.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => (a.d || "").localeCompare(b.d || ""));
    const runs = [];
    for (const m of list) { const r = runs[runs.length - 1]; if (r && m.d && r[r.length - 1].d && (Date.parse(m.d) - Date.parse(r[r.length - 1].d)) / 864e5 <= 6) r.push(m); else runs.push([m]); }
    for (const run of runs) {
      if (run.length < 2) continue;
      const files = [];
      for (const m of run) { const x = await readJSON(`web/data/m/${m.id.slice(2)}.json`, null); if (x && !x.alias) files.push([m, x]); }
      if (files.length < 2) continue;
      files.sort((a, b) => b[1].ev.length - a[1].ev.length);
      const [tm, tx] = files[0];
      const sig = (e) => e.ti + "|" + (e.res || []).slice(0, 3).map((r) => r[1] + r[4]).join(",");
      const seen = new Set(tx.ev.map(sig));
      const srcs = new Set([tx.src, ...(tx.parts || [])]);
      for (const [m, x] of files.slice(1)) {
        for (const e of x.ev) if (!seen.has(sig(e))) { seen.add(sig(e)); tx.ev.push(e); }
        // Universidades de las dos listas: la del fichero y la del índice (allí se suman las que enlazan el mismo PDF).
        for (const u of [...(x.u || []), ...(m.u || []), ...(tm.u || [])]) if (!tx.u.includes(u)) tx.u.push(u);
        if (x.d && (!tx.d || x.d < tx.d)) tx.d = x.d;
        if ((x.e || x.d) > (tx.e || "")) tx.e = x.e || x.d;
        srcs.add(x.src); for (const p of x.parts || []) srcs.add(p);
        await writeFile(`web/data/m/${m.id.slice(2)}.json`, JSON.stringify({ alias: tm.id }));
        meetsById.delete(m.id);
        for (const [u, v] of Object.entries(done)) if (v === m.id) done[u] = tm.id;
        pieces++;
      }
      tx.ev.sort((a, b) => (+a.no || 999) - (+b.no || 999));
      tx.parts = [...srcs].filter((x) => x && x !== tx.src);
      tx.n = tx.n.replace(/\s*[-–:]?\s*\b(day|session)\s*#?\s*\d+\b/gi, "").trim() || tx.n;
      await writeFile(`web/data/m/${tm.id.slice(2)}.json`, JSON.stringify(tx));
      Object.assign(tm, { n: tx.n.slice(0, 120), d: tx.d, e: tx.e, u: tx.u, ev: tx.ev.length });
      groups++;
    }
  }
  console.log("competiciones unidas:", groups, "· piezas juntadas:", pieces);
}
// Limpieza (cada ejecución): fuera los saltos (diving), que no son natación y cuyas puntuaciones se confundían con
// tiempos, y fuera las hojas de atletismo que algunas webs suben en la misma carpeta (vallas, "dash", obstáculos…).
// Una competición que se queda sin pruebas de natación desaparece de la app (y no se vuelve a leer).
{
  const TRACK = /hurdles|steeplechase|\bdash\b|meter run\b|\bmile run\b|shot put|long jump|high jump|triple jump|pole vault|javelin|discus/i;
  const BADNAME = /^(\d+-\w*|final ?results?|results?|meet|(?!ncaa|naia)[a-z]{1,4}|all events( with splits)?|(monday|tuesday|wednesday|thursday|friday|saturday|sunday)( (prelims?|finals?))?( results)?( with splits)?|(prelims?|finals?)( results)?|)$/i;
  const fixed = { date: 0, end: 0, name: 0 };
  let evOut = 0, gone = 0;
  const kill = async (m) => {
    meetsById.delete(m.id); gone++;
    for (const [u, v] of Object.entries(done)) if (v === m.id) done[u] = 0;
    await rm(`web/data/m/${m.id.slice(2)}.json`, { force: true });
  };
  await pool([...meetsById.values()], 16, async (m) => {
    const f = `web/data/m/${m.id.slice(2)}.json`;
    const x = await readJSON(f, null);
    if (!x || x.alias || !x.ev) return;
    if (x.ev.some((e) => TRACK.test(e.ti || ""))) return kill(m);
    const ev = x.ev.filter((e) => !isDivingEvent(e.ti));
    let ch = ev.length !== x.ev.length;
    evOut += x.ev.length - ev.length;
    if (!ev.length) return kill(m);
    x.ev = ev; m.ev = ev.length;
    // Fecha: si el documento no la traía, la de su dirección (/documents/2026/11/14/…).
    const ud = /\/documents\/(20\d\d)\/(\d{1,2})\/(\d{1,2})\//.exec(x.src || m.src || "");
    if (!x.d && ud) { x.d = m.d = `${ud[1]}-${ud[2].padStart(2, "0")}-${ud[3].padStart(2, "0")}`; x.e = m.e = x.d; ch = true; fixed.date++; }
    // Fin imposible (antes del inicio o semanas después, p. ej. "2042"): una competición dura como mucho unos días.
    if (x.d && x.e && (x.e < x.d || Date.parse(x.e) - Date.parse(x.d) > 10 * 864e5)) { x.e = m.e = x.d; ch = true; fixed.end++; }
    // Nombre que es solo el del archivo ("99-Pub", "FinalResults", "Saturday Finals with Splits"): se nombra por sus equipos.
    if (BADNAME.test((x.n || "").trim()) && (x.u || []).length) { x.n = m.n = x.u.length <= 3 ? x.u.join(" vs ") : `${x.u.slice(0, 3).join(", ")} +${x.u.length - 3}`; ch = true; fixed.name++; }
    if (ch) await writeFile(f, JSON.stringify(x));
  });
  console.log("limpieza: pruebas de saltos quitadas:", evOut, "· competiciones quitadas (solo saltos o atletismo):", gone, "· arreglos:", JSON.stringify(fixed));
}
// Todas las universidades que nadan en cada competición (no solo la que enlazó el PDF): así sale en la ficha de cada
// equipo participante (p. ej. Drury en el SMU Invite). Equipo de los resultados → universidad con alias-equipos.json.
{
  const al = (await readJSON("web/data/alias-equipos.json", { a: {} })).a || {};
  const clean = (t) => String(t || "").replace(/\s*\((m|w)\)\s*$/i, "").trim();
  let added = 0;
  await pool([...meetsById.values()], 16, async (m) => {
    const f = `web/data/m/${m.id.slice(2)}.json`;
    const x = await readJSON(f, null);
    if (!x || x.alias || !x.ev) return;
    const n = new Map();
    for (const e of x.ev) for (const r of e.res || []) { const u = al[r[2]] || al[clean(r[2])]; if (u) n.set(u, (n.get(u) || 0) + 1); }
    const extra = [...n].filter(([u, k]) => k >= 3 && !m.u.includes(u)).map(([u]) => u);
    if (!extra.length) return;
    m.u = [...m.u, ...extra]; x.u = m.u; added += extra.length;
    await writeFile(f, JSON.stringify(x));
  });
  console.log("universidades añadidas a sus competiciones:", added);
}
const meets = [...meetsById.values()].sort((a, b) => (b.d || "").localeCompare(a.d || ""));
await writeFile("web/data/encuentros.json", JSON.stringify({ v: VER, updated: new Date().toISOString().slice(0, 10), meets, done, pastDone: [...pastDone], recapDone: idx.recapDone || [], rr: idx.rr }));
console.log("nadadores:", list.length, "marcas nuevas o mejoradas:", marks, "· con marcas:", list.filter((s) => Object.keys(s.b).length).length);
console.log("ejemplos:", meets.slice(0, 15).map((m) => `${m.d} ${m.n} [${m.u.join(", ")}] ${m.ev} pruebas`).join("\n"));
await rm(TMP, { recursive: true, force: true });
clearInterval(keepAlive);
