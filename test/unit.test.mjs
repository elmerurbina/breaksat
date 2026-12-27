import test from "node:test";
import assert from "node:assert/strict";
import { slope, breakPoint, summarizeQueries, summarizeTotals } from "../skills/breaksat/scripts/lib/analyze.mjs";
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
