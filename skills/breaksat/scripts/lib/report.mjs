// Writes one self-contained HTML file: no scripts, fonts or images are loaded from elsewhere.
import fs from "node:fs";
import path from "node:path";
import { breakPoint } from "./analyze.mjs";

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const num = (n) => Math.round(n).toLocaleString("en-US");
const short = (n) => (n >= 1e6 ? +(n / 1e6).toFixed(1) + "M" : n >= 1e4 ? +(n / 1e3).toFixed(1) + "K" : num(n));
const time = (ms) => (ms == null ? "–" : ms >= 1000 ? (ms / 1000).toFixed(1) + " s" : ms >= 10 ? Math.round(ms) + " ms" : ms.toFixed(1) + " ms");
const size = (b) => (b >= 1e6 ? (b / 1e6).toFixed(1) + " MB" : b >= 1000 ? num(b / 1000) + " KB" : b + " bytes");
const lower = (s) => s.charAt(0).toLowerCase() + s.slice(1);
const dedent = (s) => { const l = s.split("\n"), n = Math.min(...l.filter((x) => x.trim()).map((x) => x.match(/^\s*/)[0].length)); return l.map((x) => x.slice(Number.isFinite(n) ? n : 0)).join("\n"); };
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

// Reports get shared, so anything that looks like a secret is hidden.
export const redact = (text) => String(text ?? "")
  .replace(/(\w+:\/\/[^:\s/"']+:)[^@\s"']+@/g, "$1•••@")
  .replace(/\b(sk|pk|rk|ghp|gho|xox[abp]|AKIA|eyJ)[-_A-Za-z0-9.]{12,}/g, "•••")
  .replace(/((?:password|passwd|secret|token|api_?key)["']?\s*[:=]\s*["'`])[^"'`]+/gi, "$1•••");

export function writeReport({ dir, before, after, findings: findingsFile }) {
  const load = (label) => { const f = path.join(dir, label + ".json"); if (!fs.existsSync(f)) throw new Error(`${f} was not found. Run the measurement first.`); return JSON.parse(fs.readFileSync(f, "utf8")); };
  const a = load(before), b = after ? load(after) : null;
  if (b && (b.sizes.join() !== a.sizes.join() || b.budgetMs !== a.budgetMs)) throw new Error("The two runs used different sizes or time limits, so they cannot be compared.");
  const out = path.join(dir, "report.html");
  fs.writeFileSync(out, page(a, b, readFindings(findingsFile, a)));
  return out;
}

// Code is copied from the real file the first time, then kept, so it still shows the original after a fix.
function readFindings(file, data) {
  if (!fs.existsSync(file)) return [];
  const list = JSON.parse(fs.readFileSync(file, "utf8")), root = process.cwd(); let changed = false;
  for (const f of list) {
    for (const key of ["title", "endpoint", "why"]) if (!f[key]) throw new Error(`${file}: every finding needs "${key}".`);
    if (!data.endpoints.some((e) => e.name === f.endpoint)) throw new Error(`${file}: "${f.endpoint}" is not a measured endpoint.`);
    if (!["measured", "read"].includes(f.basis)) throw new Error(`${file}: "${f.title}" needs "basis": "measured" or "read".`);
    if (!f.file || f.code) continue;
    const full = path.resolve(root, f.file);
    if (path.relative(root, full).startsWith("..") || path.isAbsolute(path.relative(root, full))) throw new Error(`${file}: ${f.file} is outside the project.`);
    const lines = fs.readFileSync(full, "utf8").split(/\r?\n/), [from, to = from] = f.lines ?? [];
    if (!(from >= 1 && to >= from && to <= lines.length)) throw new Error(`${file}: "lines" for ${f.file} must be within 1 and ${lines.length}.`);
    f.code = redact(lines.slice(from - 1, to).join("\n")); changed = true;
  }
  if (changed) fs.writeFileSync(file, JSON.stringify(list, null, 2));
  return list.sort((x, y) => (y.severity ?? 1) - (x.severity ?? 1));
}

const breakText = (br, unit) => (!br ? "Holds" : br.why === "error" ? `Fails at ${short(br.rows)} ${unit}` : br.why === "timeout" ? `No answer at ${short(br.rows)} ${unit}` : `${br.atOrBelow ? "Already slow at" : "Slow from about"} ${short(br.rows)} ${unit}`);
const weakest = (d) => d.endpoints.filter((e) => e.breaks).sort((x, y) => x.breaks.rows - y.breaks.rows)[0];
const crowd = (d) => d.load && breakPoint(d.load.steps.map((s) => ({ size: s.users, status: s.failed > s.requests * 0.01 ? "error" : "ok", typical: s.p95 })), d.budgetMs);

function page(a, b, findings) {
  const now = b ?? a, worst = weakest(a), nowWorst = weakest(now), max = a.sizes.at(-1), unit = esc(a.unit);
  const headline = (d, w) => (w ? (w.breaks.why === "timeout" ? `Stops answering at ${short(w.breaks.rows)} ${d.unit}` : w.breaks.why === "error" ? `Fails at ${short(w.breaks.rows)} ${d.unit}` : `Slows down ${w.breaks.atOrBelow ? "at" : "at about"} ${short(w.breaks.rows)} ${d.unit}`) : `Holds at ${short(max)} ${d.unit}`);
  const lastOk = (e) => e.results.filter((r) => r.typical != null).at(-1);
  const queries = (d) => Math.max(...d.endpoints.map((e) => lastOk(e)?.queryCount ?? 0));
  const slow = (d) => Math.max(...d.endpoints.map((e) => { const r = e.results.at(-1); return r.typical ?? (r.status === "timeout" ? d.limitMs : 0); }));
  const slowText = (d) => (d.endpoints.some((e) => e.results.at(-1).status === "timeout") ? "over " : "") + time(slow(d));
  const crowdText = (d) => { const c = crowd(d); return !d.load ? null : c ? `${c.atOrBelow ? "" : "About "}${num(c.rows)}` : `${num(d.load.steps.at(-1).users)}+`; };
  const tile = (label, was, is) => (was == null ? "" : `<div class="tile"><div class="label">${label}</div><div class="value">${esc(b ? is : was)}</div>${b ? `<div class="was">before: ${esc(lower(was))}</div>` : ""}</div>`);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(a.name)}: breaksat</title><style>${CSS}</style></head><body><main>
<header><p class="kicker">breaksat · ${esc(a.name)} · ${esc(now.when.slice(0, 10))}</p><h1>${esc(b && worst && !nowWorst ? `${headline(a, worst)}. After the fixes, it holds at ${short(max)}.` : headline(now, nowWorst))}</h1>
<p class="lead">${worst ? `The first page to slow down was <b>${esc(worst.name)}</b>. ` : ""}A page counts as slow when its typical response takes longer than ${time(a.budgetMs)}.</p></header>
<section class="tiles">${tile(`Slowest page at ${short(max)} ${unit}`, slowText(a), slowText(now))}${tile("Most database queries for one request", num(queries(a)), num(queries(now)))}${tile(`Visitors at once before it slows down`, crowdText(a), crowdText(now))}</section>
<section><h2>As the data grows</h2><p class="sub">Typical response time. Each step up the side is ten times slower.</p>${b ? LEGEND : ""}<div class="grid">${a.endpoints.map((e) => growthCard(a, e, b?.endpoints.find((x) => x.name === e.name))).join("")}</div></section>
${a.load ? `<section><h2>Many visitors at once</h2><p class="sub">95% of responses were faster than this, with ${num(a.load.size)} ${unit}. Visitors here click again as soon as a page answers, so each one stands for several real people.</p>${b ? LEGEND : ""}<div class="card">${loadChart(a, b)}</div></section>` : ""}
<section><h2>What to fix</h2>${findings.length ? findings.map((f) => findingCard(f, a, b)).join("") : `<p class="sub">No explained findings yet. The measured signals are listed below.</p>`}${signals(a, findings)}</section>
${weights(now)}
<section><h2>All measurements</h2>${table(a, b)}</section>
<section><h2>Share it</h2><div class="card share">${shareCard(a, b, headline(a, worst), headline(now, nowWorst))}</div><button id="save">Save as image</button></section>
<footer><h2>How this was measured</h2><ul><li>A temporary database was filled with made-up data, and every page was called up to 10 times at each size. "Typical" is the middle result.</li><li>Everything ran on one computer. Real servers, networks and data will give different times. Query counts and the way time grows carry over better than exact milliseconds.</li><li>Only pages that read data were tested, and only the ones listed here. Security was not tested.</li><li>Code marked "Found by reading the code" is a judgement, not a measurement.</li></ul></footer>
</main><div id="tip" role="status"></div><script>${JS}</script></body></html>`;
}

const LEGEND = `<div class="legend"><span><i class="s1"></i>Before</span><span><i class="s2"></i>After</span></div>`;
const point = (x, y, series, tip, hollow) => `<g class="pt" tabindex="0" role="img" aria-label="${esc(tip)}" data-tip="${esc(tip)}"><circle cx="${x}" cy="${y}" r="14" fill="transparent"/><circle cx="${x}" cy="${y}" r="4.5" class="dot ${series}${hollow ? " hollow" : ""}"/></g>`;

function growthCard(d, before, after) {
  const W = 320, H = 170, L = 44, R = 16, T = 12, B = 26, top = Math.log10(d.limitMs), x = (i) => L + ((W - L - R) * i) / (d.sizes.length - 1), y = (ms) => T + (H - T - B) * (1 - Math.max(0, Math.min(1, Math.log10(Math.max(1, ms)) / top)));
  const line = (e, cls, label) => {
    const pts = e.results.map((r, i) => ({ r, i, ms: r.typical ?? (r.status === "timeout" ? d.limitMs : null) })).filter((p) => p.ms != null);
    return `<polyline class="line ${cls}" points="${pts.map((p) => `${x(p.i)},${y(p.ms)}`).join(" ")}"/>` + pts.map((p) => point(x(p.i), y(p.ms), cls, `${label}${num(p.r.size)} ${d.unit}: ${p.r.typical == null ? "no answer within " + time(d.limitMs) : `${time(p.ms)}, ${p.r.queryCount} ${p.r.queryCount === 1 ? "query" : "queries"}`}`, p.r.typical == null)).join("");
  };
  const e = after ?? before, untested = e.untested, state = e.breaks, failed = e.results.find((r) => r.status === "error");
  return `<div class="card"><h3>${esc(before.name)}</h3><code class="path">${esc(before.path)}</code><p class="state ${untested ? "" : state ? "bad" : "good"}"><span aria-hidden="true">${untested ? "?" : state ? "▲" : "✓"}</span> ${untested ? "Could not be tested" : esc(breakText(state, d.unit))}${failed ? ` (error ${failed.code || ""})` : ""}${after && before.breaks && !state ? ` <small>before: ${esc(lower(breakText(before.breaks, d.unit)))}</small>` : ""}</p>
<svg viewBox="0 0 ${W} ${H}" role="group" aria-label="${esc(before.name)} response time by data size">${[1, 10, 100, 1000, 10000].filter((t) => t <= d.limitMs).map((t) => `<line class="gridline" x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}"/><text x="${L - 6}" y="${y(t) + 4}" text-anchor="end">${t >= 1000 ? t / 1000 + " s" : t + " ms"}</text>`).join("")}
<line class="limit" x1="${L}" x2="${W - R}" y1="${y(d.budgetMs)}" y2="${y(d.budgetMs)}"/><text x="${L + 4}" y="${y(d.budgetMs) - 5}">Limit: ${time(d.budgetMs)}</text>${d.sizes.map((s, i) => `<text x="${x(i)}" y="${H - 8}" text-anchor="${i === d.sizes.length - 1 ? "end" : i ? "middle" : "start"}">${short(s)}</text>`).join("")}${line(before, "s1", after ? "Before, " : "")}${after ? line(after, "s2", "After, ") : ""}</svg></div>`;
}

function loadChart(a, b) {
  const W = 720, H = 240, L = 54, R = 20, T = 14, B = 40, steps = a.load.steps, peak = Math.max(a.budgetMs * 1.1, ...[a, b].filter((d) => d?.load).flatMap((d) => d.load.steps.map((s) => s.p95)));
  const unit = 10 ** Math.floor(Math.log10(peak)), stepSize = [0.2, 0.5, 1, 2].map((m) => m * unit).find((s) => peak / s <= 5) ?? unit * 5, max = Math.ceil(peak / stepSize) * stepSize;
  const users = steps.map((s) => s.users), x = (u) => L + ((W - L - R) * u) / users.at(-1), y = (ms) => T + (H - T - B) * (1 - ms / max);
  const line = (d, cls, label) => `<polyline class="line ${cls}" points="${d.load.steps.map((s) => `${x(s.users)},${y(s.p95)}`).join(" ")}"/>` + d.load.steps.map((s) => point(x(s.users), y(s.p95), cls, `${label}${s.users} at once: ${time(s.p95)}, ${num(s.perSecond)} answers per second, ${s.failed} failed`)).join("");
  return `<svg viewBox="0 0 ${W} ${H}" role="group" aria-label="Response time by visitors at once">${Array.from({ length: Math.round(max / stepSize) + 1 }, (_, i) => i * stepSize).map((t) => `<line class="gridline" x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}"/><text x="${L - 6}" y="${y(t) + 4}" text-anchor="end">${max >= 1000 ? +(t / 1000).toFixed(1) + " s" : t + " ms"}</text>`).join("")}<line class="limit" x1="${L}" x2="${W - R}" y1="${y(a.budgetMs)}" y2="${y(a.budgetMs)}"/><text x="${L + 6}" y="${y(a.budgetMs) - 5}">Limit: ${time(a.budgetMs)}</text>${users.filter((u, i) => !i || x(u) - x(users[i - 1]) > 24).map((u) => `<text x="${x(u)}" y="${H - 20}" text-anchor="middle">${u}</text>`).join("")}<text x="${(L + W - R) / 2}" y="${H - 3}" text-anchor="middle">visitors at once</text>${line(a, "s1", b ? "Before, " : "")}${b?.load ? line(b, "s2", "After, ") : ""}</svg>`;
}

function findingCard(f, a, b) {
  const was = a.endpoints.find((e) => e.name === f.endpoint), is = b?.endpoints.find((e) => e.name === f.endpoint);
  const last = (e) => { const r = e.results.at(-1); return r.typical == null ? (r.status === "timeout" ? "no answer" : "error") : `${time(r.typical)}, ${num(r.queryCount)} ${r.queryCount === 1 ? "query" : "queries"}`; };
  const level = { 3: "Fix first", 2: "Important", 1: "Worth fixing" }[f.severity ?? 1] ?? "Worth fixing";
  const proof = was.detected.filter((d) => f.signals?.includes(d.type));
  return `<article class="card finding"><p class="chips"><span class="chip l${f.severity ?? 1}">${level}</span><span class="chip">${f.basis === "measured" ? "Measured" : "Found by reading the code"}</span><span class="chip">${esc(f.endpoint)}</span></p><h3>${esc(f.title)}</h3><p>${esc(f.why)}</p>
${proof.length ? `<ul class="proof">${proof.map((d) => `<li>${esc(d.title)}. ${esc(redact(d.evidence))}</li>`).join("")}</ul>` : ""}
<div class="codes">${f.code ? `<figure><figcaption>Now <span>${esc(f.file)}:${f.lines[0]}</span></figcaption><pre>${esc(dedent(f.code))}</pre></figure>` : ""}${f.suggestion ? `<figure><figcaption>${b ? "Fix" : "Suggested"}${f.suggestionFile ? ` <span>${esc(f.suggestionFile)}</span>` : ""}</figcaption><pre>${esc(redact(f.suggestion))}</pre></figure>` : ""}</div>
${is ? `<p class="result">Whole page at ${num(a.sizes.at(-1))} ${esc(a.unit)}: ${last(was)} → <b>${last(is)}</b></p>` : ""}</article>`;
}

function signals(d, findings) {
  const rest = d.endpoints.flatMap((e) => e.detected.filter((s) => !findings.some((f) => f.endpoint === e.name && f.signals?.includes(s.type))).map((s) => ({ e, s })));
  return rest.length ? `<details><summary>${rest.length} more measured signal${rest.length > 1 ? "s" : ""}</summary><ul>${rest.map(({ e, s }) => `<li><b>${esc(e.name)}:</b> ${esc(s.title)}. ${esc(redact(s.evidence))}${s.sql ? `<br><code>${esc(redact(clip(s.sql, 200)))}</code>` : ""}</li>`).join("")}</ul></details>` : "";
}

function weights(d) {
  const pages = d.endpoints.map((e) => ({ e, r: e.results.filter((r) => r.page).at(-1) })).filter((p) => p.r);
  if (!pages.length) return "";
  return `<section><h2>Loading in the browser</h2><p class="sub">Estimated download on a slow phone connection (1.6 Mbit/s), from compressed HTML, scripts and styles. Images, fonts and the time to run scripts are not included.</p><div class="scroll"><table><tr><th>Page</th><th>Files</th><th>Download</th><th>Estimated time</th></tr>${pages.map(({ e, r }) => `<tr><td>${esc(e.name)}</td><td>${r.page.files}</td><td>${size(r.page.bytes)}</td><td>${time((r.page.bytes * 8) / 1600 + r.typical)}</td></tr>`).join("")}</table></div></section>`;
}

function table(a, b) {
  const rows = [];
  for (const e of a.endpoints) for (const [i, r] of e.results.entries()) for (const [label, x] of [["Before", r], ["After", b?.endpoints.find((q) => q.name === e.name)?.results[i]]]) {
    if (!x) continue;
    const same = label === "After" && r.hash && x.hash ? (r.hash === x.hash ? "Same" : r.sorted && r.sorted === x.sorted ? "Same, other order" : a.when.slice(0, 10) === b.when.slice(0, 10) ? "Changed" : "Measure both on one day") : "–";
    rows.push(`<tr><td>${esc(e.name)}</td><td>${num(r.size)}</td>${b ? `<td>${label}</td>` : ""}${x.status === "ok" ? `<td>${time(x.typical)}</td><td>${time(x.slowest)}</td><td>${time(x.dbMs)}</td><td>${num(x.queryCount)}</td><td>${size(x.bytes)}</td>` : `<td colspan="5">${x.status === "timeout" ? `No answer within ${time(a.limitMs)}${x.skipped ? " at a smaller size, so skipped" : ""}` : `Error ${x.code || ""}`}</td>`}${b ? `<td>${same}</td>` : ""}</tr>`);
  }
  return `<div class="scroll"><table><tr><th>Page</th><th>${esc(a.unit)}</th>${b ? "<th>Run</th>" : ""}<th>Typical</th><th>Slowest</th><th>In database</th><th>Queries</th><th>Size</th>${b ? "<th>Answer</th>" : ""}</tr>${rows.join("")}</table></div>`;
}

function shareCard(a, b, was, is) {
  const items = a.endpoints.map((e) => { const o = e.results.at(-1), n = b?.endpoints.find((x) => x.name === e.name)?.results.at(-1); const v = (r) => r && (r.typical ?? (r.status === "timeout" ? a.limitMs : null)); return { name: e.name, o: v(o), n: v(n), late: o.typical == null }; }).filter((x) => x.o != null).sort((x, y) => y.o - x.o).slice(0, 3);
  const peak = Math.max(...items.map((i) => Math.max(i.o, i.n ?? 0))), bar = (v) => Math.max(6, (620 * v) / peak), F = `font-family="system-ui,-apple-system,Segoe UI,sans-serif"`;
  const shape = (y, v, color) => { const w = bar(v); return `<path d="M400 ${y}h${w - 4}a4 4 0 0 1 4 4v14a4 4 0 0 1 -4 4h${4 - w}z" fill="${color}"/>`; };
  return `<svg id="share" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630" width="1200" height="630" role="img" aria-label="${esc(was)}"><rect width="1200" height="630" fill="#ffffff"/><text x="60" y="80" ${F} font-size="26" fill="#666666">${esc(clip(a.name, 50))} · breaksat</text><text x="60" y="155" ${F} font-size="54" font-weight="700" fill="#191919">${esc(clip(was, 42))}</text>${b ? `<text x="60" y="215" ${F} font-size="34" fill="#191919">After the fixes: ${esc(clip(lower(is), 50))}</text>` : ""}
${items.map((i, k) => { const y = 275 + k * 95; return `<text x="60" y="${y + 30}" ${F} font-size="26" fill="#191919">${esc(clip(i.name, 24))}</text>${shape(y, i.o, "#257de0")}<text x="${412 + bar(i.o)}" y="${y + 19}" ${F} font-size="22" fill="#191919">${i.late ? "over " : ""}${time(i.o)}</text>${i.n != null ? shape(y + 30, i.n, "#00b894") + `<text x="${412 + bar(i.n)}" y="${y + 49}" ${F} font-size="22" fill="#191919">${time(i.n)}</text>` : ""}`; }).join("")}
<text x="60" y="590" ${F} font-size="20" fill="#666666">Response time with ${num(a.sizes.at(-1))} ${esc(a.unit)}, on one test computer</text>${b ? `<rect x="900" y="575" width="16" height="16" rx="3" fill="#257de0"/><text x="924" y="590" ${F} font-size="20" fill="#666666">Before</text><rect x="1020" y="575" width="16" height="16" rx="3" fill="#00b894"/><text x="1044" y="590" ${F} font-size="20" fill="#666666">After</text>` : ""}</svg>`;
}

const DARK = "color-scheme:dark;--page:#0b0b0b;--surface:#191919;--ink:#efefef;--ink2:#9c9c9c;--grid:#303030;--ring:rgba(255,255,255,.1);--s1:#338ced;--s2:#00a888;--good:#53c556;--bad:#eb6263;--code:#111";
const CSS = `:root{color-scheme:light;--page:#f9f9f9;--surface:#fff;--ink:#191919;--ink2:#666;--grid:#e7e7e7;--ring:rgba(11,11,11,.1);--s1:#257de0;--s2:#00b894;--good:#006c10;--bad:#b42324;--code:#f5f5f5}@media(prefers-color-scheme:dark){:root:not([data-theme=light]){${DARK}}}:root[data-theme=dark]{${DARK}}
*{box-sizing:border-box}body{margin:0;background:var(--page);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}main{max-width:1080px;margin:0 auto;padding:40px 20px 64px}h1{font-size:clamp(28px,4.5vw,44px);line-height:1.15;margin:4px 0 12px;max-width:24ch;text-wrap:balance}h2{font-size:22px;margin:0 0 4px}h3{font-size:17px;margin:0}section,footer{margin-top:44px}.kicker,.sub,.lead,.was,.label,footer{color:var(--ink2)}.kicker,.sub{margin:0 0 14px}.lead{max-width:65ch;margin:0}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px}.tile,.card{background:var(--surface);border:1px solid var(--ring);border-radius:12px;padding:18px}.label,.was{font-size:14px}.value{font-size:32px;font-weight:650}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,310px),1fr));gap:14px}
.path{font-size:12px;color:var(--ink2);overflow-wrap:anywhere}.state{font-size:14px;margin:8px 0}.state span{font-weight:700}.good span{color:var(--good)}.bad span{color:var(--bad)}small{color:var(--ink2)}svg{display:block;width:100%;height:auto}svg:not(#share) text{font-size:11px;fill:var(--ink2);font-variant-numeric:tabular-nums}.gridline{stroke:var(--grid)}.limit{stroke:var(--ink2);stroke-width:1.5;stroke-dasharray:6 4}.line{fill:none;stroke-width:2;stroke-linejoin:round;stroke-linecap:round}.line.s1{stroke:var(--s1)}.line.s2{stroke:var(--s2)}.dot{stroke:var(--surface);stroke-width:2}.dot.s1{fill:var(--s1)}.dot.s2{fill:var(--s2)}.dot.hollow{fill:var(--surface);stroke:var(--s1)}.pt{outline:none}.pt:hover .dot,.pt:focus .dot{r:6.5px}
.legend{display:flex;gap:18px;font-size:14px;margin-bottom:12px}.legend i{display:inline-block;width:12px;height:12px;border-radius:50%;margin-right:6px}.legend .s1{background:var(--s1)}.legend .s2{background:var(--s2)}.finding{margin-top:14px}.finding h3{font-size:19px}.finding p{margin:8px 0;max-width:75ch}.chips{display:flex;flex-wrap:wrap;gap:6px}.chip{font-size:12px;border:1px solid var(--ring);border-radius:99px;padding:2px 10px}.chip.l3{background:var(--ink);color:var(--surface)}.proof{color:var(--ink2);font-size:14px;overflow-wrap:anywhere;padding-left:20px}
.codes{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,400px),1fr));gap:12px}figure{margin:0;min-width:0}figcaption{font-size:13px;font-weight:600;margin-bottom:4px}figcaption span{font-weight:400;color:var(--ink2)}pre{margin:0;background:var(--code);border-radius:8px;padding:12px;white-space:pre-wrap;overflow-wrap:anywhere;font:12.5px/1.55 ui-monospace,Consolas,monospace}.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:14px;font-variant-numeric:tabular-nums}th,td{text-align:left;padding:7px 12px 7px 0;border-bottom:1px solid var(--grid);white-space:nowrap}th{color:var(--ink2);font-weight:500}details{margin-top:16px}summary{cursor:pointer}details code{font-size:12px;overflow-wrap:anywhere}
.share{padding:0;overflow:hidden;max-width:720px}button{font:inherit;margin-top:12px;padding:8px 16px;border-radius:8px;border:1px solid var(--ring);background:var(--ink);color:var(--surface);cursor:pointer}footer{font-size:14px}footer li{max-width:80ch}#tip{position:fixed;pointer-events:none;opacity:0;background:var(--ink);color:var(--surface);font-size:13px;padding:6px 10px;border-radius:6px;max-width:260px;z-index:9}`;
const JS = `const t=document.getElementById("tip");const show=e=>{const p=e.target.closest(".pt");if(!p){t.style.opacity=0;return}t.textContent=p.dataset.tip;const r=p.getBoundingClientRect(),w=t.offsetWidth;t.style.left=Math.max(8,Math.min(innerWidth-w-8,r.left+r.width/2-w/2))+"px";t.style.top=Math.max(8,r.top-t.offsetHeight-4)+"px";t.style.opacity=1};document.addEventListener("pointerover",show);document.addEventListener("focusin",show);addEventListener("scroll",()=>t.style.opacity=0,{passive:true});
document.getElementById("save").onclick=()=>{const s=new XMLSerializer().serializeToString(document.getElementById("share")),i=new Image;i.onload=()=>{const c=document.createElement("canvas");c.width=1200;c.height=630;c.getContext("2d").drawImage(i,0,0);const a=document.createElement("a");a.download="breaksat.png";a.href=c.toDataURL("image/png");a.click()};i.src="data:image/svg+xml;charset=utf-8,"+encodeURIComponent(s)};`;
