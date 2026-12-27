#!/usr/bin/env node
// breaksat: grows a throwaway database, calls the app at each size, and shows where it breaks.
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { request } from "./lib/http.mjs";
import pg from "./vendor/pg.mjs";
import { startProxy } from "./lib/proxy.mjs";
import { describe, prepare, grow } from "./lib/seed.mjs";
import { startSupabase, statsCapture, supabaseLogin, supabaseAccount } from "./lib/supabase.mjs";
import { summarizeQueries, summarizeTotals, percentile, median, breakPoint, detect, fingerprint } from "./lib/analyze.mjs";
import { writeReport } from "./lib/report.mjs";

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const OUT = ".breaksat", MARK = "created by breaksat; safe to delete", LIMIT_MS = 20_000, STARTED = Date.now();
const [command = "help", ...args] = process.argv.slice(2);
const flag = (name, fallback) => { const i = args.indexOf("--" + name); return i < 0 ? fallback : args[i + 1]?.startsWith("--") || args[i + 1] === undefined ? true : args[i + 1]; };
const say = (text) => console.log(text), sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadConfig() {
  const file = flag("config", "breaksat.config.json");
  if (!fs.existsSync(file)) throw new Error(`${file} was not found. Run this from the project folder, or pass --config.`);
  const c = JSON.parse(fs.readFileSync(file, "utf8")), need = (ok, message) => { if (!ok) throw new Error(`${file}: ${message}`); };
  const apiOnly = c.database?.supabase && c.endpoints?.every((e) => e.api);
  c.app ??= {};
  need(apiOnly || (c.app.start && c.app.port), "app.start and app.port are required (only a Supabase project that measures nothing but its API can leave app out).");
  need(!c.app.start || c.app.start.includes("{port}") || c.app.portEnv, 'app.start must contain {port}, or set app.portEnv, for example "PORT".');
  need(c.database?.server || c.database?.supabase, "database.server is required (or database.supabase: true).");
  c.database.setup ??= [];
  if (!c.database.supabase) {
    need(c.database.setup.length, "database.setup is required: the commands that create the tables and a little starting data.");
    let server; try { server = new URL(c.database.server); } catch { need(false, "database.server is not a valid connection string."); }
    need(LOCAL.has(server.hostname), `database.server points to "${server.hostname}". breaksat only runs against a database on this computer.`);
  }
  for (const step of c.database.setup) need(typeof step === "string" || step.sql || step.sqlFile, 'every database.setup step must be a command, { "sql": "..." } or { "sqlFile": "..." }.');
  need(c.scale?.sizes?.length >= 2 && c.scale.tables && Object.keys(c.scale.tables).length, "scale.sizes needs at least two sizes, and scale.tables at least one table.");
  need(c.endpoints?.length, "endpoints needs at least one entry.");
  for (const e of c.endpoints) {
    need(e.name && e.path?.startsWith("/") && !e.path.startsWith("//"), "every endpoint needs a name and a path that starts with /.");
    need(!e.method || e.method === "GET", `"${e.name}" uses ${e.method}. Only GET is supported, so a test cannot send emails or take payments.`);
  }
  need(new Set(c.endpoints.map((e) => e.name)).size === c.endpoints.length, "endpoint names must be different.");
  need(c.endpoints.every((e) => !e.api || c.database.supabase), '"api": "supabase" needs database.supabase: true.');
  need(c.app.url === undefined, "app.url is not supported: breaksat starts its own copy of the app.");
  c.scale.sizes = [...c.scale.sizes].sort((a, b) => a - b);
  c.scale.unit ??= "rows"; c.budgetMs ??= 1000; c.name ??= path.basename(process.cwd());
  c.app.databaseEnv ??= c.database.supabase ? {} : ["DATABASE_URL"];
  if (flag("quick")) { c.scale.sizes = [Math.max(10, Math.round(c.scale.sizes[0] / 10)), c.scale.sizes[0]]; c.load = false; }
  c.load = c.load === false ? null : { users: [1, 5, 10, 25, 50], seconds: 3, ...c.load };
  return c;
}

const children = new Set();
function shell(cmd, env) {
  const child = spawn(cmd, { shell: true, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
  child.output = "";
  for (const s of [child.stdout, child.stderr]) s.on("data", (d) => { child.output = (child.output + d).replace(/\x1b\[[0-9;]*m/g, "").slice(-3000); });
  children.add(child); child.on("exit", () => children.delete(child));
  return child;
}
const runShell = (cmd, env) => new Promise((ok, bad) => shell(cmd, env).on("error", bad).on("exit", function (code) { code === 0 ? ok() : bad(new Error(`"${cmd}" failed:\n${this.output}`)); }));
function kill(child) {
  if (child.exitCode !== null) return;
  try { process.platform === "win32" ? execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" }) : process.kill(-child.pid, "SIGKILL"); } catch {}
}
const why = (r) => r.error ?? (r.to ? `redirects to ${r.to}, which often means the login did not work` : text(r.body));
const text = (body) => { const s = body?.toString("utf8", 0, 20_000) ?? ""; return (s.match(/<title>([^<]*)/)?.[1] ?? s.replace(/<(style|script)[\s\S]*?<\/\1>|<[^>]+>/g, " ")).replace(/\s+/g, " ").trim().slice(0, 200); };
const portFree = (port) => new Promise((ok) => { const s = net.connect({ port, host: "127.0.0.1" }); s.on("connect", () => { s.destroy(); ok(false); }).on("error", () => ok(true)); });

// Turns app.databaseEnv into real settings: a list of names gets the whole address, an object can use its parts.
function databaseEnv(c, address, supabase) {
  const u = new URL(address);
  if (c.app.databaseHost) u.hostname = c.app.databaseHost;
  const parts = { databaseUrl: u.href, url: u.href, host: u.hostname, port: u.port || "5432", user: decodeURIComponent(u.username), password: decodeURIComponent(u.password), database: u.pathname.slice(1),
    appPort: String(c.app.port), supabaseUrl: supabase?.url, supabaseAnonKey: supabase?.anon, supabaseServiceKey: supabase?.service };
  const fill = (text) => String(text).replace(/\{(\w+)\}/g, (all, key) => parts[key] ?? all);
  const env = Object.fromEntries(Object.entries(c.app.env ?? {}).map(([k, v]) => [k, fill(v)]));
  if (Array.isArray(c.app.databaseEnv)) for (const name of c.app.databaseEnv) env[name] = u.href;
  else for (const [k, v] of Object.entries(c.app.databaseEnv)) env[k] = fill(v);
  return env;
}

async function startApp(c, address, supabase) {
  if (!c.app.start) return { stop: async () => {}, child: { output: "" }, headers: await login(c, supabase.url, supabase, address) };
  if (!(await portFree(c.app.port))) throw new Error(`Port ${c.app.port} is already in use. Choose another app.port.`);
  const env = { NODE_ENV: "production", ...databaseEnv(c, address, supabase), ...(c.app.portEnv && { [c.app.portEnv]: String(c.app.port) }) };
  const child = shell(c.app.start.replaceAll("{port}", c.app.port), env), base = `http://localhost:${c.app.port}`;
  const stop = async () => {
    if (c.app.stop) await runShell(c.app.stop.replaceAll("{port}", c.app.port), env).catch(() => {});
    kill(child);
    for (let i = 0; i < 100 && !(await portFree(c.app.port)); i++) await sleep(100);
  };
  try {
    for (let i = 0; ; i++) {
      if (child.exitCode !== null || i > 360) throw new Error(`The app did not start. It must keep running and answer ${c.app.ready ?? c.endpoints[0].path}.\n${child.output}`);
      try { const r = await request(base + (c.app.ready ?? c.endpoints[0].path), { limit: 5000 }); if (r.status < 500) break; } catch {}
      await sleep(250);
    }
    return { base, stop, child, headers: await login(c, base, supabase, address) };
  } catch (error) { await stop(); throw error; }
}

async function login(c, base, supabase, address) {
  const headers = { ...c.headers };
  if (!c.login) return headers;
  if (c.login.command) { // for logins that cannot be called directly: the command prints the headers as JSON
    let out = ""; const child = shell(c.login.command, { ...databaseEnv(c, address, supabase), APP_URL: base }); child.stdout.on("data", (d) => (out += d));
    const code = await new Promise((ok) => child.on("close", ok));
    try { if (code) throw 0; return { ...headers, ...JSON.parse(out) }; } catch { throw new Error(`login.command must print JSON such as {"cookie":"session=..."}. It printed:\n${child.output}`); }
  }
  if (c.login.supabase) { const s = await supabaseLogin(supabase, c.login.supabase); return { ...headers, authorization: `Bearer ${s.token}`, cookie: s.cookie }; }
  const { path: url, method = "POST", body, csrf, token } = c.login, jar = new Map();
  const keep = (r) => { for (const x of r.headers["set-cookie"] ?? []) { const [pair] = x.split(";"), at = pair.indexOf("="); jar.set(pair.slice(0, at), pair.slice(at + 1)); } };
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  const form = c.login.form && { ...c.login.form }, extra = {};
  if (csrf) { // the form carries a hidden value that must be sent back
    const r = await request(base + (csrf.page ?? url)), html = r.body.toString(); keep(r);
    const tag = [...html.matchAll(/<(?:input|meta)[^>]*>/g)].map((m) => m[0]).find((t) => new RegExp(`name=["']?${csrf.field}["'\\s>]`).test(t));
    const value = tag?.match(/(?:value|content)=["']([^"']*)/)?.[1] ?? (csrf.cookie && jar.get(csrf.cookie));
    if (!value) throw new Error(`login.csrf: no field called "${csrf.field}" was found on ${csrf.page ?? url}.`);
    if (form) form[csrf.field] = value;
    if (csrf.header) extra[csrf.header] = value;
  }
  const r = await request(base + url, { method, headers: { "content-type": form ? "application/x-www-form-urlencoded" : "application/json", origin: base, referer: base + url, ...(jar.size && { cookie: cookie() }), ...extra }, body: form ? new URLSearchParams(form).toString() : JSON.stringify(body) });
  const before = jar.size; keep(r);
  if (r.status >= 400) throw new Error(`Login at ${url} returned ${r.status}: ${text(r.body)}`);
  if (token) {
    const value = token.field.split(".").reduce((o, k) => o?.[k], JSON.parse(r.body));
    if (!value) throw new Error(`Login worked, but its answer has no "${token.field}".`);
    return { ...headers, [token.header ?? "authorization"]: (token.prefix ?? "Bearer ") + value };
  }
  if (!r.headers["set-cookie"] || (csrf && jar.size === before && r.status === 200)) throw new Error(`Login at ${url} returned ${r.status} without a session cookie. Check the test account.`);
  return { ...headers, cookie: cookie() };
}

async function call(url, headers) {
  const start = performance.now();
  try {
    const r = await request(url, { headers, limit: LIMIT_MS });
    return { ...r, code: r.status, type: r.headers["content-type"] ?? "", to: r.headers.location, ok: r.status >= 200 && r.status < 300 };
  } catch (error) { return { ms: performance.now() - start, timeout: error.code === "BREAKSAT_TIMEOUT", ok: false, code: 0, error: error.message || error.code }; }
}

async function resolvePath(db, e) {
  let url = e.path;
  for (const [name, sql] of Object.entries(e.params ?? {})) {
    const { rows } = await db.query(sql);
    if (!rows.length) throw new Error(`params.${name} of "${e.name}" found no row.`);
    url = url.replaceAll(`{${name}}`, encodeURIComponent(Object.values(rows[0])[0]));
  }
  return url;
}

async function measure(capture, url, headers) {
  const warm = await call(url, headers);
  if (!warm.ok) return { status: warm.timeout ? "timeout" : "error", code: warm.code, note: why(warm) };
  const samples = [], began = performance.now();
  while (samples.length < 10 && (samples.length < 3 || performance.now() - began < 5000)) {
    const { value, queries, totals } = await capture(() => call(url, headers));
    if (!value.ok) return { status: value.timeout ? "timeout" : "error", code: value.code, note: why(value) };
    samples.push({ ...value, q: totals ? summarizeTotals(totals, value.ms) : summarizeQueries(queries) });
  }
  const times = samples.map((s) => s.ms), typical = median(times);
  const mid = samples.reduce((a, b) => (Math.abs(b.ms - typical) < Math.abs(a.ms - typical) ? b : a));
  return { status: "ok", samples: samples.length, typical, slowest: Math.max(...times), firstByte: median(samples.map((s) => s.first)), bytes: mid.body.length,
    hash: /json/.test(mid.type) ? fingerprint(mid.body, STARTED) : null, sorted: /json/.test(mid.type) ? fingerprint(mid.body, STARTED, true) : null, queryCount: mid.q.count, dbMs: Math.min(typical, median(samples.map((s) => s.q.dbMs))), steps: mid.q.steps,
    queries: mid.q.groups.slice(0, 12), html: /html/.test(mid.type) ? mid.body.toString("utf8") : undefined };
}

async function explain(db, q, tableRows) {
  const { sql, params, binary, role } = q.sample;
  if (!/^\s*(select|with)\b/i.test(sql) || /;\s*\S/.test(sql)) return;
  const generic = binary || role, count = Math.max(0, ...[...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));
  await db.query("BEGIN READ ONLY");
  try {
    await db.query("SET LOCAL statement_timeout = 10000");
    if (role) await db.query(`SET LOCAL ROLE ${role}`); // so the same row-level security rules apply
    if (generic) { // real values are unknown, so ask for the plan that works for any value
      await db.query("SET LOCAL plan_cache_mode = force_generic_plan");
      await db.query({ text: `PREPARE breaksat_plan AS ${sql}` });
    }
    const { rows } = generic ? await db.query(`EXPLAIN (FORMAT JSON) EXECUTE breaksat_plan${count ? `(${Array(count).fill("NULL").join(", ")})` : ""}`) : await db.query(`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`, params);
    q.plan = rows[0]["QUERY PLAN"][0].Plan;
    if (generic) q.tableRows = tableRows;
  } catch (error) { q.planError = error.message; } finally { await db.query("ROLLBACK"); if (generic) await db.query("DEALLOCATE ALL"); }
}

async function pageWeight(base, html, headers) {
  const links = [...html.matchAll(/<script[^>]+src="([^"]+)"/g), ...html.matchAll(/<link[^>]+rel="stylesheet"[^>]*href="([^"]+)"/g)].map((m) => new URL(m[1].replaceAll("&amp;", "&"), base)).filter((u) => u.origin === base);
  let bytes = gzipSync(html).length;
  const unique = [...new Set(links.map(String))];
  for (const link of unique) { const r = await call(link, headers); if (r.ok) bytes += gzipSync(r.body).length; }
  return { bytes, files: unique.length + 1 };
}

async function loadTest(c, app, urls) {
  const steps = [];
  for (const users of c.load.users) {
    const until = performance.now() + c.load.seconds * 1000, began = performance.now(), times = []; let failed = 0;
    await Promise.all(Array.from({ length: users }, async (_, i) => {
      for (let n = i; performance.now() < until; n++) { const [url, headers] = urls[n % urls.length], r = await call(url, headers); times.push(r.ms); if (!r.ok) failed++; }
    }));
    const seconds = (performance.now() - began) / 1000;
    steps.push({ users, requests: times.length, perSecond: times.length / seconds, typical: median(times), p95: percentile(times, 0.95), failed });
    say(`  ${users} at once: 95% answered within ${Math.round(steps.at(-1).p95)} ms, ${failed} of ${times.length} failed`);
  }
  return steps;
}

async function run() {
  const c = loadConfig(), label = flag("label", flag("quick") ? "quick" : "before");
  if (!/^[\w-]+$/.test(label)) throw new Error("--label may only contain letters, numbers, - and _.");
  const name = "breaksat_" + c.name.toLowerCase().replace(/\W+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
  let admin, db, proxy, app, supabase, created = false;
  const cleanup = async () => {
    await app?.stop().catch(() => {});
    for (const child of children) kill(child);
    await proxy?.close().catch(() => {}); await db?.end().catch(() => {});
    if (supabase) await supabase.stop();
    if (created && !flag("keep")) await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch((e) => say(`Could not remove ${name}: ${e.message}`));
    await admin?.end().catch(() => {});
  };
  let stopping; const interrupt = () => (stopping ??= cleanup().then(() => process.exit(130)));
  process.once("SIGINT", interrupt).once("SIGTERM", interrupt);
  const crash = (error) => { console.error(`\nbreaksat stopped because of an internal error. Please report it.\n${error?.stack ?? error}`); stopping ??= cleanup().then(() => process.exit(1)); };
  process.once("uncaughtException", crash).once("unhandledRejection", crash);
  const connect = async (url) => { const client = new pg.Client({ connectionString: url }); client.on("error", () => {}); await client.connect(); return client; };
  try {
    let direct, watched, capture;
    if (c.database.supabase) {
      say("Starting a separate, temporary Supabase (the first time it downloads about 1.5 GB, which can take many minutes)");
      const began = Date.now(), alive = setInterval(() => say(`  still starting, ${Math.round((Date.now() - began) / 60_000)} min`), 60_000);
      try { supabase = await startSupabase({ name: name.slice(9), exclude: c.database.exclude, runShell }); } finally { clearInterval(alive); }
      db = await connect(supabase.admin); direct = watched = supabase.databaseUrl; capture = statsCapture(db);
    } else {
      const server = new URL(c.database.server), target = new URL(server); target.pathname = "/" + name; target.search = "";
      admin = await connect(server.href).catch((e) => { throw new Error(`Could not connect to database.server: ${e.message || e.code}`); });
      const { rows: [old] } = await admin.query("SELECT shobj_description(oid, 'pg_database') AS note FROM pg_database WHERE datname = $1", [name]);
      if (old && old.note !== MARK) throw new Error(`A database called ${name} exists and was not made by breaksat. Rename it or change "name".`);
      if (old) await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
      await admin.query(`CREATE DATABASE ${name}`); created = true; await admin.query(`COMMENT ON DATABASE ${name} IS '${MARK}'`);
      say(`Setting up a throwaway database (${name})`);
      db = await connect(target.href); direct = target.href;
      proxy = await startProxy({ host: server.hostname.replace(/[[\]]/g, ""), port: Number(server.port || 5432) }); capture = proxy.capture;
      const through = new URL(target); through.hostname = "127.0.0.1"; through.port = proxy.port; watched = through.href;
    }
    const setupEnv = databaseEnv(c, direct, supabase);
    if (c.login?.supabase) await supabaseAccount(supabase, c.login.supabase);
    for (const step of c.database.setup) typeof step === "string" ? await runShell(step.replaceAll("{port}", c.app.port), setupEnv) : await db.query(step.sql ?? fs.readFileSync(step.sqlFile, "utf8"));
    const schema = await describe(db, c.scale); await prepare(db, schema);
    if (c.app.build && !flag("skip-build")) { say("Building the app"); await runShell(c.app.build, { NODE_ENV: "production", ...setupEnv }); }
    app = await startApp(c, watched, supabase);
    const endpoints = c.endpoints.map((e) => ({ name: e.name, path: e.path, results: [] }));
    const loadSize = c.scale.sizes[Math.floor((c.scale.sizes.length - 1) / 2)]; let load = null;
    for (const size of c.scale.sizes) {
      const counts = await grow(db, schema, size, c.scale);
      say(`\n${size.toLocaleString("en-US")} ${c.scale.unit}`);
      for (const [table, { rows, target }] of Object.entries(counts)) if (rows < target * 0.95) say(`  Note: ${table} reached ${rows} of ${target} rows because of its unique rules`);
      const urls = [], tableRows = Object.fromEntries((await db.query("SELECT relname, max(reltuples)::float8 AS n FROM pg_class WHERE relkind = 'r' GROUP BY 1")).rows.map((x) => [x.relname, x.n]));
      for (const [i, e] of c.endpoints.entries()) {
        const mine = endpoints[i], previous = mine.results.at(-1), path = await resolvePath(db, e);
        const headers = e.api ? { ...app.headers, apikey: supabase.anon, authorization: app.headers.authorization ?? `Bearer ${supabase.anon}` } : app.headers, url = (e.api ? supabase.url : app.base) + path; urls.push([url, headers]);
        if (previous?.status === "timeout") { mine.results.push({ size, status: "timeout", skipped: true }); say(`  ${e.name}: skipped, it already timed out`); continue; }
        const result = { size, ...(await measure(capture, url, headers)) };
        for (const q of [...(result.queries ?? [])].slice(0, 4)) await explain(db, q, tableRows);
        for (const q of result.queries ?? []) delete q.sample;
        if (result.html) { result.page = await pageWeight(app.base, result.html, app.headers); delete result.html; }
        mine.results.push(result);
        say(`  ${e.name}: ${result.status === "ok" ? `${Math.round(result.typical)} ms, ${result.queryCount} queries` : `${result.status} ${result.code || ""}${result.note ? `, ${result.note}` : ""}`}`);
        if (result.status === "error" && previous?.status !== "error") {
          await sleep(200);
          if (app.child.output.trim()) say("    The app printed:\n" + app.child.output.trim().split("\n").slice(-12).map((l) => "    | " + l.slice(0, 200)).join("\n"));
          if (!previous) say("    It fails with the smallest data too, so this is a setup problem, not a size problem. Fix it and run again.");
        }
      }
      if (c.load && size === loadSize) { // straight to the database, so the counting proxy cannot slow the test down
        say(`\nMany visitors at once, with ${size.toLocaleString("en-US")} ${c.scale.unit}`);
        await app.stop(); app = await startApp(c, direct, supabase);
        load = { size, steps: await loadTest(c, app, urls) };
        await app.stop(); app = await startApp(c, watched, supabase);
      }
    }
    if (endpoints.every((e) => e.results.every((r) => !r.queryCount))) say(`\nWarning: no page sent any query. The app is probably using another database: check app.databaseEnv for every variable that holds its address.`);
    for (const e of endpoints) { e.untested = e.results[0].status === "error"; e.breaks = e.untested ? null : breakPoint(e.results, c.budgetMs); e.detected = detect(e, c.budgetMs); }
    const data = { version: 1, name: c.name, label, unit: c.scale.unit, sizes: c.scale.sizes, budgetMs: c.budgetMs, limitMs: LIMIT_MS, when: new Date().toISOString(), endpoints, load };
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(path.join(OUT, label + ".json"), JSON.stringify(data, null, 1));
    say(`\nWhat was found (${OUT}/${label}.json)`);
    for (const e of endpoints) {
      say(`\n${e.name} ${e.path}: ${e.untested ? "could not be tested" : e.breaks ? `breaks at about ${e.breaks.rows.toLocaleString("en-US")} ${c.scale.unit}` : "holds"}`);
      for (const d of e.detected) say(`  [${d.type}] ${d.title}. ${d.evidence}${d.hint ? " " + d.hint : ""}${d.sql ? `\n      ${d.sql.slice(0, 160)}` : ""}`);
    }
  } finally { process.off("SIGINT", interrupt); await cleanup(); }
}

try {
  if (command === "run") await run();
  else if (command === "check") { const c = loadConfig(); say(`The configuration for ${c.name} is valid.`); }
  else if (command === "report") say(`Report: ${writeReport({ dir: OUT, before: flag("before", "before"), after: flag("after"), findings: flag("findings", path.join(OUT, "findings.json")) })}`);
  else say(`breaksat <command>\n\n  check    Check breaksat.config.json\n  run      Measure the app   --label before|after  --quick  --skip-build  --keep  --config <file>\n  run --quick  Try the configuration with little data first\n  report   Write the report  --before <label>  --after <label>  --findings <file>`);
} catch (error) { console.error(`\nbreaksat: ${error.message}`); process.exitCode = 1; }
