import test from "node:test";
import assert from "node:assert/strict";
import { connect } from "../skills/breaksat/scripts/lib/db.mjs";

const server = process.env.BREAKSAT_TEST_DB, opts = { skip: !server && "BREAKSAT_TEST_DB is not set" };

test("the database client reads values, sends values and survives errors", opts, async () => {
  const db = await connect(server);
  try {
    const { rows: [row] } = await db.query(`SELECT 1::int2 AS a, -5::int4 AS b, 9007199254740993::int8 AS c, 1.5::float8 AS d, true AS e, false AS f, NULL::int AS g, '{"x":[1]}'::jsonb AS h, 'ñ😀' AS i, '' AS "j k", 7::oid AS l`);
    assert.deepEqual(row, { a: 1, b: -5, c: "9007199254740993", d: 1.5, e: true, f: false, g: null, h: { x: [1] }, i: "ñ😀", "j k": "", l: 7 });
    assert.deepEqual((await db.query("SELECT $1::text AS a, $2::int AS b, $3::text AS c", ["it's ñ", 4, null])).rows, [{ a: "it's ñ", b: 4, c: null }]);
    await assert.rejects(db.query("SELECT * FROM missing_table"), (e) => e.code === "42P01" && /missing_table/.test(e.message));
    await assert.rejects(db.query("SELECT $1::int", ["x"]), /invalid input/);
    await db.query("CREATE TEMP TABLE t (a int NOT NULL, b int UNIQUE); INSERT INTO t VALUES (1, 1)");
    await assert.rejects(db.query("INSERT INTO t VALUES (NULL, 2)"), (e) => e.column === "a" && /null/.test(e.detail));
    await assert.rejects(db.query("COPY t FROM STDIN"), /not supported/);
    assert.equal((await db.query("SELECT repeat('x', 5000000) AS big")).rows[0].big.length, 5e6);
    assert.equal((await db.query("SELECT g FROM generate_series(1, 50000) g")).rows.at(-1).g, 50_000);
    const many = await Promise.all(Array.from({ length: 50 }, (_, i) => db.query(`SELECT ${i} AS n`)));
    assert.deepEqual(many.map((r) => r.rows[0].n), Array.from({ length: 50 }, (_, i) => i));
    await assert.rejects(db.query("SELECT pg_terminate_backend(pg_backend_pid())")); await assert.rejects(db.query("SELECT 1"));
  } finally { await db.end(); }
});

test("a wrong password or database is explained", opts, async () => {
  const wrong = new URL(server); wrong.password = "wrong"; const trusted = await connect(wrong.href).catch((e) => void assert.match(e.message, /password/)); await trusted?.end(); // some local servers accept any password
  const missing = new URL(server); missing.pathname = "/no_such_db"; await assert.rejects(connect(missing.href), /does not exist/);
  await assert.rejects(connect("postgres://a:b@127.0.0.1:1/x"), /ECONNREFUSED/);
});
