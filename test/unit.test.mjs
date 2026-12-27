import test from "node:test";
import assert from "node:assert/strict";
import { fingerprint, detect, slope, breakPoint, summarizeQueries, summarizeTotals } from "../skills/breaksat/scripts/lib/analyze.mjs";
import { separateConfig } from "../skills/breaksat/scripts/lib/supabase.mjs";
import { redact } from "../skills/breaksat/scripts/lib/report.mjs";
import { order } from "../skills/breaksat/scripts/lib/seed.mjs";

const at = (size, typical, status = "ok") => ({ size, typical, status });

test("the breaking point lies between the last good and the first bad size", () => {
  assert.equal(breakPoint([at(100, 10), at(1000, 100)], 1000), null);
  const { rows } = breakPoint([at(1000, 100), at(10_000, 10_000)], 1000);
  assert.ok(rows > 1000 && rows < 10_000, String(rows));
  assert.equal(breakPoint([at(100, 10), at(1000, undefined, "timeout")], 1000).why, "timeout");
});

test("a subquery searched for each row is named, and no index is suggested for it", () => {
  const plan = (filter) => ({ "Node Type": "Seq Scan", "Relation Name": "Comment", "Plan Rows": 3, Filter: filter, Plans: [{ "Node Type": "Materialize", "Parent Relationship": "SubPlan", "Subplan Name": "SubPlan 1", "Plan Rows": 300_000 }] });
  const page = (filter) => detect({ results: [1000, 100_000].map((size) => ({ size, status: "ok", typical: 3500, dbMs: 3490, bytes: 1, steps: 1, queryCount: 1, queries: [{ sql: "s", count: 1, repeats: 0, ms: 3400, maxRows: 3, plan: plan(filter), tableRows: { Comment: 300_000 } }] })) }, 1000).map((d) => d.type);
  assert.deepEqual(page('(("articleId" = 1) AND ((ANY (id = (SubPlan 1).col1))))'), ["subquery"]);
  assert.deepEqual(page('(("articleId" = 1) AND ((ANY (id = (hashed SubPlan 1).col1))))'), ["missing-index"]);
});

test("answers are compared without run times and random ids", () => {
  const since = Date.parse("2026-01-02T10:00:00Z"), f = (o) => fingerprint(Buffer.from(JSON.stringify(o)), since);
  const a = "11111111-1111-4111-8111-111111111111", b = "22222222-2222-4222-8222-222222222222";
  assert.equal(f({ id: a, at: "2026-01-02T10:00:05.123Z" }), f({ id: b, at: "2026-01-02T10:09:00.5+00:00" }));
  assert.notEqual(f({ at: "2026-01-01T00:00:00Z" }), f({ at: "2025-12-01T00:00:00Z" }), "stored dates still count");
  assert.notEqual(f([a, b]), f([a, a]));
  const any = (o) => fingerprint(Buffer.from(JSON.stringify(o)), since, true);
  assert.notEqual(f([{ n: 1 }, { n: 2 }]), f([{ n: 2 }, { n: 1 }])); assert.equal(any([{ n: 1 }, { n: 2 }]), any([{ n: 2 }, { n: 1 }])); assert.notEqual(any([{ n: 1 }]), any([{ n: 2 }]));
  assert.notEqual(f({ total: 1 }), f({ total: 2 }));
});

test("Supabase totals drop setup queries and count calls", () => {
  const s = summarizeTotals([{ sql: "select set_config($1,$2,true)", count: 1, ms: 1, rows: 1 }, { sql: "BEGIN", count: 1, ms: 0, rows: 0 }, { sql: "SELECT * FROM a WHERE id = $1", count: 3, ms: 6, rows: 3, role: "anon" }], 100);
  assert.equal(s.count, 3); assert.equal(s.dbMs, 6); assert.equal(s.groups.length, 1);
});

test("the Supabase copy gets its own name and ports, also with Windows line endings", () => {
  const toml = separateConfig('# Name\r\nproject_id = "mine"\r\n[api]\r\nport = 54321\r\n[db]\r\nshadow_port = 54320\r\nmax_rows = 1000\r\n', "breaksat-x");
  assert.match(toml, /^# Name\nproject_id = "breaksat-x"\n/); assert.match(toml, /\nport = 55621\n/); assert.match(toml, /shadow_port = 55620/); assert.match(toml, /max_rows = 1000/);
  assert.ok(!toml.includes("\r") && !toml.includes("mine"));
  assert.equal(separateConfig('project_id = "a"\n[inbucket]\n# old\nport = 1\n[auth]\nx = 1\n', "b"), 'project_id = "b"\n[auth]\nx = 1\n');
  assert.match(separateConfig("[api]\nport = 1\n", "breaksat-y"), /^project_id = "breaksat-y"/);
});

test("secrets do not reach the report", () => {
  const key = "sk_live_" + "a1B2c3D4e5F6g7H8i9J0k1L2";
  assert.ok(!redact(`const k = "${key}"`).includes(key));
  assert.ok(!redact("postgres://user:hunter2pass@db/x").includes("hunter2pass"));
});

test("parents are filled before children, and loops do not hang", () => {
  const t = (...parents) => ({ keys: parents.map((parent) => ({ parent, pairs: [["x", "id"]] })) });
  assert.deepEqual(order({ c: t("b"), b: t("a"), a: t("a") }), ["a", "b", "c"]);
  assert.equal(order({ a: t("b"), b: t("a") }).length, 2);
});
