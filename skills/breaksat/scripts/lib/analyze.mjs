// Turns raw measurements into findings. Each finding quotes the number that triggered it.
export const shape = (sql) => sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/'(?:[^']|'')*'/g, "?").replace(/\b\d+(\.\d+)?\b/g, (n, _d, at, all) => (all[at - 1] === "$" ? n : "?"))
  .replace(/\(\s*\$\d+(\s*,\s*\$\d+)+\s*\)/g, "($…)").replace(/\s+/g, " ").trim();
const NOISE = /^(begin|commit|rollback|set |show |discard|deallocate|savepoint|release|select \? ?$)/i;
export const median = (list) => percentile(list, 0.5);
export function percentile(list, p) {
  const s = [...list].sort((a, b) => a - b);
  if (!s.length) return null;
  const at = (s.length - 1) * p, low = Math.floor(at);
  return s[low] + (s[Math.ceil(at)] - s[low]) * (at - low);
}

export function summarizeQueries(queries) {
  const real = queries.filter((q) => q.sql && !NOISE.test(q.sql.trim()));
  const groups = new Map(), seen = new Map();
  let busy = 0, end = 0, steps = 0;
  for (const q of [...real].sort((a, b) => a.start - b.start)) {
    if (q.start >= end) steps++;
    busy += Math.max(0, q.end - Math.max(q.start, end));
    end = Math.max(end, q.end);
    const key = shape(q.sql);
    const g = groups.get(key) ?? groups.set(key, { sql: key, count: 0, ms: 0, rows: 0, maxRows: 0, bytes: 0, repeats: 0, sample: q }).get(key);
    g.count++; g.ms += q.end - q.start; g.rows += q.rows; g.bytes += q.bytes; g.maxRows = Math.max(g.maxRows, q.rows);
    const exact = q.sql + "\0" + (q.key ?? "");
    seen.set(exact, (seen.get(exact) ?? 0) + 1);
    if (seen.get(exact) > 1) g.repeats++;
  }
  return { count: real.length, dbMs: busy, steps, groups: [...groups.values()].sort((a, b) => b.ms - a.ms) };
}

// Postgres statistics give totals per query, not single calls, so repeated values and order are unknown.
export function summarizeTotals(rows, limit) {
  const groups = rows.filter((r) => !NOISE.test(r.sql.trim()) && !/^\s*select\s+set_config\(/i.test(r.sql)).map((r) => ({ sql: shape(r.sql), count: r.count, ms: r.ms, rows: r.rows, maxRows: Math.round(r.rows / r.count), bytes: 0, repeats: 0, unknown: true, sample: r }));
  return { count: groups.reduce((n, g) => n + g.count, 0), dbMs: Math.min(limit, groups.reduce((n, g) => n + g.ms, 0)), steps: 0, groups: groups.sort((a, b) => b.ms - a.ms) };
}

export const slope = (points) => {
  const p = points.filter(([x, y]) => x > 0 && y > 0);
  if (p.length < 2) return 0;
  const [[x1, y1], [x2, y2]] = [p[0], p.at(-1)];
  return Math.log(y2 / y1) / Math.log(x2 / x1);
};

// Where the typical response crosses the budget. Never guesses beyond the largest size tested.
export function breakPoint(results, budget) {
  const over = results.findIndex((r) => r.status !== "ok" || r.typical > budget);
  if (over < 0) return null;
  const b = results[over], a = results[over - 1];
  if (b.status !== "ok") return { rows: b.size, why: b.status };
  if (!a) return { rows: b.size, atOrBelow: true, why: "slow" };
  const t = Math.log(budget / a.typical) / Math.log(b.typical / a.typical);
  const rows = Math.exp(Math.log(a.size) + t * Math.log(b.size / a.size));
  const digits = 10 ** (Math.floor(Math.log10(rows)) - 1);
  return { rows: Math.round(rows / digits) * digits, why: "slow" };
}

function walk(plan, visit) { visit(plan); for (const child of plan.Plans ?? []) walk(child, visit); }

export function detect(endpoint, budget) {
  const measured = endpoint.results.filter((r) => r.typical != null), last = measured.at(-1), found = [];
  if (!last) return found;
  const fmt = (n) => Math.round(n).toLocaleString("en-US");
  for (const q of last.queries) {
    const others = q.count - q.repeats;
    if (others >= 5) found.push({ type: "n+1", severity: 3, title: `One query is sent ${fmt(q.count)} times per request`, sql: q.sql,
      evidence: `${fmt(q.count)} calls${q.unknown ? "" : ` with ${fmt(others)} different values`}, ${fmt(q.ms)} ms in total` });
    if (q.repeats >= 1) found.push({ type: "duplicate", severity: 1, title: `The same question is asked ${fmt(q.repeats + 1)}${others > 1 ? " or more" : ""} times`, sql: q.sql,
      evidence: `${fmt(q.repeats)} of ${fmt(q.count)} calls repeated an earlier one with the same values` });
    const first = measured[0].queries.find((f) => f.sql === q.sql);
    if (q.maxRows >= 500 && first && slope([[measured[0].size, first.maxRows], [last.size, q.maxRows]]) > 0.5)
      found.push({ type: "unbounded", severity: 2, title: `Loads ${fmt(q.maxRows)} rows, and more as data grows`, sql: q.sql,
        evidence: `${fmt(first.maxRows)} rows at the smallest size, ${fmt(q.maxRows)} at the largest` });
    if (q.plan) walk(q.plan, (node) => {
      const loops = node["Actual Loops"] ?? 1, kept = q.tableRows ? node["Plan Rows"] : (node["Actual Rows"] ?? 0) * loops;
      const removed = q.tableRows ? (node.Filter ? (q.tableRows[node["Relation Name"]] ?? 0) - kept : 0) : (node["Rows Removed by Filter"] ?? 0) * loops;
      if (!/Seq Scan/.test(node["Node Type"]) || removed < 5000 || kept > removed / 10) return;
      const columns = [...new Set([...(node.Filter ?? "").matchAll(/\(\(?"?(\w+)"?\)?(?:::\w+)? (?:=|<|>|<=|>=) /g)].map((m) => m[1]))];
      found.push({ type: "missing-index", severity: 2, title: `Reads ${fmt(removed + kept)} rows of ${node["Relation Name"]} to keep ${fmt(kept)}`, sql: q.sql,
        evidence: `Full table scan${q.tableRows ? " (estimated by Postgres)" : ""}. Filter: ${node.Filter}`, hint: columns.length ? `Check whether an index on ${node["Relation Name"]} (${columns.join(", ")}) helps.` : undefined });
    });
  }
  const appMs = last.typical - last.dbMs, growth = slope(measured.map((r) => [r.size, Math.max(1, r.typical - r.dbMs)]));
  if (appMs > 200 && appMs > last.typical * 0.5) found.push({ type: "app-time", severity: appMs > budget ? 3 : 2, title: `${fmt(appMs)} ms is spent in the app's own code, not in queries`,
    evidence: `${Math.round((appMs / last.typical) * 100)}% of the response time. ${growth > 1.4 ? "It grows faster than the data, which suggests a loop inside a loop." : "Includes reading query results and building the response."}` });
  if (last.bytes > 500_000) found.push({ type: "payload", severity: last.bytes > 2_000_000 ? 2 : 1, title: `Sends ${(last.bytes / 1e6).toFixed(1)} MB per response`,
    evidence: `${(measured[0].bytes / 1e6).toFixed(2)} MB at the smallest size, before compression` });
  if (last.steps >= 4 && last.dbMs > last.typical * 0.5 && last.queryCount - last.queries.reduce((n, q) => n + q.repeats, 0) >= 3 && !found.some((f) => f.type === "n+1"))
    found.push({ type: "waterfall", severity: 1, title: `${last.steps} queries run one after another`, evidence: `Waiting for them is ${Math.round((last.dbMs / last.typical) * 100)}% of the response time. Read the code to see which are independent.` });
  return found.sort((a, b) => b.severity - a.severity);
}
