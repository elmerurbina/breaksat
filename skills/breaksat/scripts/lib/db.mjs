// A small Postgres client for databases on this computer, so the skill needs no other package.
import { createHash, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from "node:crypto";
import net from "node:net";
import os from "node:os";

const number = Number, READ = { 16: (v) => v === "t", 21: number, 23: number, 26: number, 700: number, 701: number, 114: JSON.parse, 3802: JSON.parse }; // by type; everything else stays text
const int = (n, size = 4) => { const b = Buffer.alloc(size); size === 2 ? b.writeInt16BE(n) : b.writeInt32BE(n); return b; };
const str = (text) => Buffer.from(text + "\0");
const message = (type, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from(type), int(body.length + 4), body]); };
const md5 = (...parts) => { const h = createHash("md5"); for (const p of parts) h.update(p); return h.digest("hex"); };
const hmac = (key, text) => createHmac("sha256", key).update(text).digest();

function failure(body) { // the server's error: a letter, then a text, for each detail
  const fields = Object.fromEntries(body.toString("utf8").split("\0").filter(Boolean).map((x) => [x[0], x.slice(1)]));
  return Object.assign(new Error(fields.M ?? "The database reported an error."), { code: fields.C, detail: fields.D, column: fields.c });
}

export async function connect(address) {
  const url = new URL(address), user = decodeURIComponent(url.username) || os.userInfo().username, password = decodeURIComponent(url.password), database = decodeURIComponent(url.pathname.slice(1)) || user;
  const socket = net.connect({ host: url.hostname.replace(/[[\]]/g, ""), port: Number(url.port || 5432) });
  socket.setNoDelay(true);
  let job = null, lost = null, last = Promise.resolve(), chunks = [], size = 0, wanted = 5, scram;

  const lose = (error) => { lost ??= error; const j = job; job = null; j?.bad(lost); };
  socket.on("error", lose).on("close", () => lose(new Error("The connection to the database was closed.")));
  socket.on("data", (chunk) => {
    chunks.push(chunk); size += chunk.length;
    if (size < wanted) return;
    const data = Buffer.concat(chunks); let at = 0; wanted = 5;
    while (data.length - at >= 5) {
      const length = data.readInt32BE(at + 1) + 1;
      if (data.length - at < length) { wanted = length; break; }
      try { read(String.fromCharCode(data[at]), data.subarray(at + 5, at + length)); } catch (error) { lose(error); socket.destroy(); return; }
      at += length;
    }
    chunks = at < data.length ? [data.subarray(at)] : []; size = data.length - at;
  });

  function read(type, body) {
    if (type === "R") return signIn(body.readInt32BE(0), body.subarray(4));
    if (!job) return;
    if (type === "T") {
      let p = 2; job.rows = [];
      job.columns = Array.from({ length: body.readInt16BE(0) }, () => { const end = body.indexOf(0, p), name = body.toString("utf8", p, end), kind = body.readInt32BE(end + 7); p = end + 19; return [name, READ[kind]]; });
    } else if (type === "D") {
      let p = 2; const row = {};
      for (const [name, convert] of job.columns) {
        const length = body.readInt32BE(p); p += 4;
        if (length < 0) { row[name] = null; continue; }
        const text = body.toString("utf8", p, p + length); p += length; row[name] = convert ? convert(text) : text;
      }
      job.rows.push(row);
    } else if (type === "E") { job.error ??= failure(body); if (job.starting) lose(job.error); }
    else if (type === "G") socket.write(message("f", str("COPY FROM STDIN is not supported here")));
    else if (type === "Z") { const j = job; job = null; j.error ? j.bad(j.error) : j.ok({ rows: j.rows }); }
  }

  function signIn(kind, body) {
    if (kind === 0) return;
    if (kind !== 12 && !password) throw new Error("The database asks for a password, and the address has none.");
    if (kind === 3) socket.write(message("p", str(password)));
    else if (kind === 5) socket.write(message("p", str("md5" + md5(md5(password, user), body))));
    else if (kind === 10) {
      if (!body.toString().split("\0").includes("SCRAM-SHA-256")) throw new Error("The database uses a kind of sign-in that is not supported.");
      scram = { nonce: randomBytes(18).toString("base64") }; scram.first = `n=,r=${scram.nonce}`;
      socket.write(message("p", str("SCRAM-SHA-256"), int(scram.first.length + 3), Buffer.from("n,," + scram.first)));
    } else if (kind === 11) {
      const server = body.toString(), part = Object.fromEntries(server.split(",").map((x) => [x[0], x.slice(2)]));
      if (!part.r?.startsWith(scram.nonce)) throw new Error("The database gave a wrong answer while signing in.");
      const salted = pbkdf2Sync(password.normalize("NFKC"), Buffer.from(part.s, "base64"), Number(part.i), 32, "sha256");
      const key = hmac(salted, "Client Key"), final = `c=biws,r=${part.r}`, all = `${scram.first},${server},${final}`;
      const proof = hmac(createHash("sha256").update(key).digest(), all).map((b, i) => b ^ key[i]);
      scram.expected = hmac(hmac(salted, "Server Key"), all);
      socket.write(message("p", Buffer.from(`${final},p=${Buffer.from(proof).toString("base64")}`)));
    } else if (kind === 12) {
      const signature = Buffer.from(body.toString().match(/^v=([^,]+)/)?.[1] ?? "", "base64");
      if (signature.length !== 32 || !timingSafeEqual(signature, scram.expected)) throw new Error("The database could not prove who it is.");
    } else throw new Error("The database uses a kind of sign-in that is not supported.");
  }

  const send = (data, more) => new Promise((ok, bad) => { if (lost) return bad(lost); job = { ok, bad, rows: [], columns: [], ...more }; socket.write(data); });
  const start = Buffer.concat([int(196608), ...["user", user, "database", database, "client_encoding", "UTF8", ""].map(str)]);
  await send(Buffer.concat([int(start.length + 4), start]), { starting: true });

  return {
    // Without values the text may hold several statements; the rows of the last one that has any are returned.
    query(sql, values) {
      const fill = (v) => { if (v === null || v === undefined) return int(-1); const b = Buffer.from(String(v)); return Buffer.concat([int(b.length), b]); };
      const data = () => !values?.length ? message("Q", str(sql)) : Buffer.concat([message("P", str(""), str(sql), int(0, 2)),
        message("B", str(""), str(""), int(0, 2), int(values.length, 2), ...values.map(fill), int(0, 2)), message("D", str("P")), message("E", str(""), int(0)), message("S")]);
      const result = last.then(() => send(data())); last = result.catch(() => {});
      return result;
    },
    async end() { await last; if (socket.destroyed) return; await new Promise((r) => { socket.once("close", r); socket.end(message("X")); }); },
  };
}
