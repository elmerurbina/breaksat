// A small HTTP client. The built-in fetch can crash the whole process when a server closes connections early.
import http from "node:http";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";

const agent = new http.Agent({ keepAlive: true }), UNPACK = { gzip: gunzipSync, deflate: inflateSync, br: brotliDecompressSync };

export function request(url, { method = "GET", headers = {}, body, limit = 20_000 } = {}, again = true) {
  return new Promise((ok, bad) => {
    const start = performance.now(), sent = { accept: "*/*", "accept-encoding": "gzip, deflate, br", "user-agent": "breaksat", ...headers };
    if (body !== undefined) sent["content-length"] = Buffer.byteLength(body);
    const req = http.request(url, { method, agent, headers: sent });
    const timer = setTimeout(() => req.destroy(Object.assign(new Error(`no answer after ${limit / 1000} seconds`), { code: "BREAKSAT_TIMEOUT" })), limit);
    const fail = (error) => {
      clearTimeout(timer);
      // A kept connection may close just as it is used again. That says nothing about the page, so ask once more.
      if (again && method === "GET" && req.reusedSocket && error.code === "ECONNRESET") ok(request(url, { method, headers, body, limit }, false)); else bad(error);
    };
    req.on("error", fail).on("response", (res) => {
      const first = performance.now() - start, parts = [];
      res.on("data", (d) => parts.push(d)).on("error", fail).on("end", () => {
        clearTimeout(timer);
        const ms = performance.now() - start, unpack = UNPACK[res.headers["content-encoding"]];
        try { const raw = Buffer.concat(parts); ok({ status: res.statusCode, headers: res.headers, body: unpack && raw.length ? unpack(raw) : raw, first, ms }); } catch (error) { bad(error); }
      });
    });
    req.end(body);
  });
}
