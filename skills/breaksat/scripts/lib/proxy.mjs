// A small Postgres proxy. The app connects here instead of to the database, so every query is
// counted and timed without changing the app, whatever ORM or language it uses.
import net from "node:net";

const SSL_REQUEST = 80877103, GSS_REQUEST = 80877104, CANCEL_REQUEST = 80877102;

export async function startProxy({ host, port }) {
  const state = { log: null, active: 0 };
  const sockets = new Set();
  const server = net.createServer((client) => {
    const upstream = net.connect({ host, port });
    sockets.add(client).add(upstream);
    client.setNoDelay(true); upstream.setNoDelay(true);
    const close = () => { client.destroy(); upstream.destroy(); sockets.delete(client); sockets.delete(upstream); };
    for (const s of [client, upstream]) s.on("error", close).on("close", close);
    track(client, upstream, state);
  });
  await new Promise((ok, bad) => server.once("error", bad).listen(0, "127.0.0.1", ok));
  return {
    port: server.address().port,
    async capture(fn) {
      const log = (state.log = []);
      try {
        const value = await fn();
        // Give work the app started but did not wait for a moment to finish, so it is not blamed on the next request.
        for (let i = 0; i < 40 && state.active > 0; i++) await new Promise((r) => setTimeout(r, 5));
        return { value, queries: log.filter((q) => q.end) };
      } finally { state.log = null; }
    },
    async close() { for (const s of sockets) s.destroy(); await new Promise((r) => server.close(r)); },
  };
}

function track(client, upstream, state) {
  const statements = new Map(), portals = new Map(), queue = [];
  let started = false, buffer = Buffer.alloc(0), lastEnd = 0;

  const push = (entry) => {
    entry.start = performance.now();
    entry.rows = 0; entry.bytes = 0;
    if (!entry.sync) { state.active++; state.log?.push(entry); }
    queue.push(entry);
  };
  const finish = (entry) => {
    entry.end = performance.now();
    entry.start = Math.max(entry.start, lastEnd); // pipelined queries wait for the one before
    lastEnd = entry.end;
    state.active--;
  };

  client.on("data", (chunk) => {
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
    let at = 0;
    while (true) {
      if (!started) {
        if (buffer.length - at < 8) break;
        const length = buffer.readInt32BE(at), code = buffer.readInt32BE(at + 4);
        if (buffer.length - at < length) break;
        const message = buffer.subarray(at, at + length);
        at += length;
        if (code === SSL_REQUEST || code === GSS_REQUEST) { client.write("N"); continue; }
        upstream.write(message);
        if (code !== CANCEL_REQUEST) started = true;
        continue;
      }
      if (buffer.length - at < 5) break;
      const length = buffer.readInt32BE(at + 1);
      if (buffer.length - at < length + 1) break;
      const message = buffer.subarray(at, at + length + 1);
      readFrontend(String.fromCharCode(message[0]), message.subarray(5));
      upstream.write(message);
      at += length + 1;
    }
    buffer = at ? Buffer.from(buffer.subarray(at)) : buffer;
  });
  client.on("end", () => upstream.end());

  function readFrontend(type, body) {
    let p = 0;
    const text = () => { const end = body.indexOf(0, p); const s = body.toString("utf8", p, end); p = end + 1; return s; };
    if (type === "Q") push({ sql: text(), params: [], simple: true });
    else if (type === "P") { const name = text(); statements.set(name, text()); }
    else if (type === "B") {
      const portal = text(), statement = text();
      const formats = Array.from({ length: body.readInt16BE(p) }, (_, i) => body.readInt16BE(p + 2 + i * 2));
      p += 2 + formats.length * 2;
      const count = body.readInt16BE(p); p += 2;
      const params = []; let binary = false; const from = p;
      for (let i = 0; i < count; i++) {
        const size = body.readInt32BE(p); p += 4;
        if (size < 0) { params.push(null); continue; }
        if ((formats.length === 1 ? formats[0] : formats[i]) === 1) binary = true;
        params.push(body.toString("utf8", p, p + size)); p += size;
      }
      portals.set(portal, { sql: statements.get(statement) ?? "", params, binary, key: body.toString("base64", from, p) });
    } else if (type === "E") push({ ...(portals.get(text()) ?? { sql: "", params: [] }) });
    else if (type === "S") push({ sync: true });
  }

  // Replies can be large, so only the 5-byte message headers are read and bodies are skipped.
  const header = Buffer.alloc(5); let have = 0, skip = 0;
  upstream.on("data", (chunk) => {
    if (!client.write(chunk)) { upstream.pause(); client.once("drain", () => upstream.resume()); }
    for (let i = 0; i < chunk.length;) {
      if (skip) { const n = Math.min(skip, chunk.length - i); skip -= n; i += n; continue; }
      header[have++] = chunk[i++];
      if (have === 5) { have = 0; const length = header.readInt32BE(1); skip = length - 4; readBackend(String.fromCharCode(header[0]), length); }
    }
  });
  upstream.on("end", () => client.end());

  function readBackend(type, length) {
    const current = queue[0];
    if (!current) return;
    if (type === "D") { current.rows++; current.bytes += length; }
    else if ("CIsE".includes(type) && !current.simple && !current.sync) { if (type === "E") current.failed = true; finish(queue.shift()); }
    else if (type === "E") current.failed = true;
    else if (type === "Z") {
      while (queue.length) { const entry = queue.shift(); if (entry.sync) break; finish(entry); if (entry.simple) break; }
    }
  }
}
