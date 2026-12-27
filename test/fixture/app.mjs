import http from "node:http";
import pg from "../../skills/breaksat/scripts/vendor/pg.mjs";
const e = process.env, pool = new pg.Pool(e.DB_URL ? { connectionString: e.DB_URL } : { host: e.DB_HOST, port: e.DB_PORT, database: e.DB_NAME, user: e.DB_USER, password: e.DB_PASSWORD });
const q = (...a) => pool.query(...a), one = async (sql) => Object.values((await q(sql)).rows[0])[0];
const pages = {
  "/simple": async () => (await q('select count(*) from "Post"; select 2 as two')).map((r) => r.rows),
  "/named": async () => { for (let i = 0; i < 6; i++) await q({ name: "n", text: 'select id from "Post" where slug=$1', values: ["bk" + i] }); return []; },
  "/binary": async () => (await q('select $1::bytea as b, count(*) from "Post" where score > 0', [Buffer.from("hi")])).rows,
  "/sqlerror": async () => { await q('select nope from "Post" where id=$1', ["x"]).catch(() => {}); return (await q('select 1 as one from "Post" limit 1')).rows; },
  "/parallel": async () => { await Promise.all([1, 2, 3].map(() => q("select pg_sleep(0.1)"))); return []; },
  "/loop": async () => { const { rows } = await q('select id from "Post" order by id limit 40'); for (const r of rows) await q('select "tagId" from "PostTag" where "postId"=$1', [r.id]); return rows; },
  "/scan": async () => (await q('select id from "Post" where body=$1', ["body 7"])).rows,
  "/all": async () => (await q('select id, slug from "Post"')).rows,
  "/boom": async () => { if ((await one('select count(*)::int from "Post"')) > 500) throw new Error("too many"); return []; },
  "/slow": async () => { if ((await one('select count(*)::int from "Post"')) >= 200) await new Promise((r) => setTimeout(r, 60_000)); return "<b>"; },
  "/consistent": async () => { if (await one('select count(*)::int from view_log v left join "Post" p on p.id=v.post where p."authorId" is distinct from v.author')) throw new Error("copied column does not match its parent"); return []; },
  "/nodb": async () => [],
};
http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://x"); let body = ""; for await (const d of req) body += d;
  try {
    if (pathname === "/closes") { await one("select 1"); res.shouldKeepAlive = false; res.useChunkedEncodingByDefault = false; res.write("x".repeat(3e6)); return res.end(); } // no length, then closed
    if (pathname === "/ready") return res.end("ok");
    if (pathname === "/login" && req.method === "GET") { res.setHeader("set-cookie", "csrf=c1; Path=/"); return res.end('<form><input type="hidden" name="_token" value="secret1"><input name="user"></form>'); }
    if (pathname === "/login") {
      if (!body.includes("_token=secret1") || req.headers.cookie !== "csrf=c1") { res.statusCode = 403; return res.end("bad token"); }
      res.statusCode = 302; res.setHeader("location", "/"); res.setHeader("set-cookie", "sid=ok; HttpOnly"); return res.end();
    }
    if (pathname === "/token") return res.end('{"data":{"token":"t1"}}');
    if (!/sid=ok/.test(req.headers.cookie) && req.headers.authorization !== "Bearer t1") { res.statusCode = 302; res.setHeader("location", "/login"); return res.end(); }
    if (!pages[pathname]) { res.statusCode = 404; return res.end(); }
    const answer = JSON.stringify(await pages[pathname]()); res.setHeader("content-type", "application/json"); res.end(answer);
  } catch (error) { console.error(error.message); res.statusCode = 500; res.end(error.message); }
}).listen(process.env.PORT);
