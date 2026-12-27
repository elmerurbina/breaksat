import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import pg from "./vendor/pg.mjs";

const here = path.dirname(fileURLToPath(import.meta.url)), packed = process.env.BREAKSAT_TEST_PACKED; // a folder with the joined scripts of tools/pack.mjs
const tool = packed ? path.join(packed, "breaksat-measure.mjs") : path.join(here, "../skills/breaksat/scripts/breaksat.mjs"), reportTool = packed ? [path.join(packed, "breaksat-report.mjs")] : [tool, "report"];
const server = process.env.BREAKSAT_TEST_DB, opts = { concurrency: true, skip: !server && "BREAKSAT_TEST_DB is not set" };
const node = (file) => `node "${path.join(here, "fixture", file)}"`;
const parts = { DB_HOST: "{host}", DB_PORT: "{port}", DB_NAME: "{database}", DB_USER: "{user}", DB_PASSWORD: "{password}" };
const pages = (...names) => names.map((name) => ({ name, path: "/" + name }));

function config(name, port, more = {}) {
  return { name, app: { start: node("app.mjs"), port, portEnv: "PORT", ready: "/ready", databaseEnv: ["DB_URL"], ...more.app }, database: { server, setup: [node("setup.mjs")], ...more.database },
    scale: { unit: "posts", sizes: [100, 1000], tables: { "User": 0.2, "Post": 1 }, ...more.scale }, login: more.login ?? { path: "/token", body: {}, token: { field: "data.token" } }, load: more.load ?? false, endpoints: more.endpoints ?? pages("simple") };
}
const made = [];
after(() => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
async function breaksat(c, args = ["run"]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "breaksat-test-")); made.push(dir);
  fs.writeFileSync(path.join(dir, "breaksat.config.json"), JSON.stringify(c));
  const child = spawn(process.execPath, [tool, ...args], { cwd: dir, env: { ...process.env, DB_URL: "" } });
  let out = ""; for (const s of [child.stdout, child.stderr]) s.on("data", (d) => (out += d));
  const code = await new Promise((ok) => child.on("close", ok)), file = path.join(dir, ".breaksat/before.json");
  const data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : null;
  return { code, out, dir, data, page: (name) => data.endpoints.find((e) => e.name === name) };
}
async function sql(text) { const c = new pg.Client({ connectionString: server }); await c.connect(); try { return (await c.query(text)).rows; } finally { await c.end(); } }
const signals = (page) => page.detected.map((d) => d.type);

test("measures an awkward app and finds the planted problems", opts, async () => {
  const names = ["simple", "named", "binary", "sqlerror", "parallel", "loop", "scan", "all", "boom", "consistent", "closes"];
  const r = await breaksat(config("t full", 4321, {
    app: { databaseEnv: parts }, login: { path: "/login", form: { user: "x" }, csrf: { field: "_token" } }, load: { users: [1, 3], seconds: 1 }, endpoints: pages(...names),
    scale: { sizes: [100, 20_000], tables: { "TagNote": 1, "PostTag": 2, view_log: 2, "Post": 1, "User": 0.2, "other.profile": 0.2 }, columns: { "Post.body": "'body ' || g" }, links: { "view_log.post": "Post.id" }, copy: { "view_log.author": "post.authorId" } },
  }));
  assert.equal(r.code, 0, r.out);
  const count = (name) => r.page(name).results[0].queryCount;
  assert.equal(count("named"), 6); assert.equal(count("sqlerror"), 2); assert.equal(count("parallel"), 3); assert.equal(count("loop"), 41);
  assert.equal(r.page("parallel").results[0].steps, 1, "queries at the same time are one step");
  assert.ok(signals(r.page("loop")).includes("n+1"), r.out);
  assert.ok(signals(r.page("scan")).includes("missing-index"), r.out);
  assert.ok(signals(r.page("all")).includes("unbounded"), r.out);
  assert.equal(r.page("closes").results.at(-1).bytes, 3e6);
  assert.equal(r.page("consistent").results.at(-1).status, "ok", r.out);
  assert.equal(r.page("boom").results.at(-1).status, "error"); assert.match(r.out, /too many/);
  assert.equal(r.data.load.steps.length, 2);
  assert.equal((await sql("SELECT FROM pg_database WHERE datname = 'breaksat_t_full'")).length, 0, "the temporary database is removed");
  const report = await new Promise((ok) => spawn(process.execPath, [...reportTool, "--after", "before"], { cwd: r.dir }).on("close", ok));
  assert.equal(report, 0); assert.match(fs.readFileSync(path.join(r.dir, ".breaksat/report.html"), "utf8"), /t full[\s\S]*Same/);
});

test("a page that stops answering is reported and not called again", opts, async () => {
  const r = await breaksat(config("t slow", 4322, { scale: { sizes: [100, 200, 300] }, endpoints: pages("slow", "nodb") }));
  assert.equal(r.code, 0, r.out); assert.equal(r.page("slow").breaks.why, "timeout"); assert.equal(r.page("slow").results[2].skipped, true); assert.equal(r.page("nodb").breaks, null);
});

test("setup mistakes are explained", opts, async () => {
  const [noQueries, noLogin, badTable, badStart] = await Promise.all([
    breaksat(config("t none", 4323, { endpoints: pages("nodb") })),
    breaksat({ ...config("t login", 4324), login: undefined }),
    breaksat(config("t table", 4325, { scale: { tables: { user: 1 } } })),
    breaksat(config("t start", 4326, { app: { start: "node missing.mjs" } })),
  ]);
  assert.match(noQueries.out, /no page sent any query/);
  assert.match(noLogin.out, /redirects to \/login/); assert.match(noLogin.out, /could not be tested/);
  assert.match(badTable.out, /"user" is in scale.tables but does not exist/); assert.equal(badTable.code, 1);
  assert.match(badStart.out, /The app did not start[\s\S]*missing\.mjs/);
  assert.equal((await sql("SELECT FROM pg_database WHERE datname ~ '^breaksat_t_(none|login|table|start)'")).length, 0);
});

test("a database that breaksat did not make is left alone", opts, async () => {
  await sql("DROP DATABASE IF EXISTS breaksat_t_foreign"); await sql("CREATE DATABASE breaksat_t_foreign");
  try {
    const r = await breaksat(config("t foreign", 4327));
    assert.equal(r.code, 1); assert.match(r.out, /was not made by breaksat/);
    assert.equal((await sql("SELECT FROM pg_database WHERE datname = 'breaksat_t_foreign'")).length, 1);
  } finally { await sql("DROP DATABASE breaksat_t_foreign"); }
});

test("unsafe configurations are refused", async () => {
  const base = config("t safe", 4328, { database: { server: "postgres://a:b@127.0.0.1/x" } });
  const bad = async (change, message) => { const c = structuredClone(base); change(c); const r = await breaksat(c, ["check"]); assert.equal(r.code, 1); assert.match(r.out, message); };
  assert.equal((await breaksat(base, ["check"])).code, 0);
  await Promise.all([
    bad((c) => (c.database.server = "postgres://u:p@db.example.com/prod"), /only runs against a database on this computer/),
    bad((c) => (c.endpoints[0].method = "POST"), /Only GET/),
    bad((c) => (c.endpoints[0].path = "//evil.example"), /path that starts with/),
    bad((c) => (c.app.url = "https://example.com"), /its own copy/),
    bad((c) => c.endpoints.push(c.endpoints[0]), /must be different/),
  ]);
});
