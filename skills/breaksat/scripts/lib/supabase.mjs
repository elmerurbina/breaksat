// Runs a second, separate copy of the project's local Supabase, so the user's own local data stays untouched.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const SHIFT = 1300; // moves every port, so both copies can run at the same time
const SKIP = "studio,imgproxy,logflare,vector,edge-runtime,mailpit,supavisor,postgres-meta";

// Gives the copy its own project name and ports.
export function separateConfig(toml, project) {
  toml = toml.replaceAll("\r\n", "\n").replace(/^([ \t]*(?:\w*_)?port[ \t]*=[ \t]*)(\d+)/gm, (_, key, port) => key + (Number(port) + SHIFT));
  toml = toml.replace(/^\[inbucket\][\s\S]*?(?=^\[|(?![\s\S]))/m, ""); // the test mailbox is not started, and newer versions refuse this old name
  const line = `project_id = "${project}"`;
  return /^[ \t]*project_id[ \t]*=/m.test(toml) ? toml.replace(/^[ \t]*project_id[ \t]*=.*$/m, line) : `${line}\n${toml}`;
}

// Uses the Supabase program the user already has: the project's own, or one installed on the computer. Nothing is downloaded.
function findCli() {
  for (const program of ["npx --no-install supabase", "supabase"]) try { execFileSync(`${program} --version`, { shell: true, stdio: "ignore", timeout: 60_000 }); return program; } catch {}
  throw new Error("The Supabase program was not found. Add the supabase package to the project, or install it as supabase.com/docs/guides/local-development/cli/getting-started explains.");
}

export async function startSupabase({ name, exclude, runShell }) {
  const source = path.resolve("supabase");
  if (!fs.existsSync(path.join(source, "config.toml"))) throw new Error('database.supabase is true, but supabase/config.toml was not found. Run "supabase init" in the project first.');
  const project = "breaksat-" + name.replaceAll("_", "-"), dir = path.join(os.tmpdir(), project), target = path.join(dir, "supabase");
  const program = findCli(), cli = (args) => runShell(`${program} ${args} --workdir "${dir}"`);
  const stop = async () => { await cli("stop --no-backup").catch(() => {}); fs.rmSync(dir, { recursive: true, force: true }); };
  if (fs.existsSync(dir)) await stop();
  fs.mkdirSync(target, { recursive: true });
  for (const item of fs.readdirSync(source)) if (!/^(\.temp|\.branches|\.env.*)$/.test(item)) fs.cpSync(path.join(source, item), path.join(target, item), { recursive: true });
  const file = path.join(target, "config.toml");
  fs.writeFileSync(file, separateConfig(fs.readFileSync(file, "utf8"), project));
  try {
    await cli(`start -x ${exclude ?? SKIP}`);
    const out = execFileSync(`${program} status -o env --workdir "${dir}"`, { shell: true, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const env = Object.fromEntries([...out.matchAll(/^(\w+)="?([^"\r\n]*)"?/gm)].map((m) => [m[1], m[2]]));
    if (!env.DB_URL || !env.API_URL) throw new Error("Supabase started, but its address could not be read.");
    const db = new URL(env.DB_URL), admin = new URL(env.DB_URL); admin.username = "supabase_admin";
    if (!["127.0.0.1", "localhost"].includes(db.hostname)) throw new Error("Supabase did not start on this computer.");
    return { stop, admin: admin.href, url: env.API_URL, anon: env.ANON_KEY ?? env.PUBLISHABLE_KEY, service: env.SERVICE_ROLE_KEY ?? env.SECRET_KEY, databaseUrl: env.DB_URL };
  } catch (error) { await stop(); throw error; }
}

// Supabase's API talks to its database inside Docker, where the counting proxy cannot sit, so Postgres's own statistics are used.
const ROLES = "('anon', 'authenticated', 'service_role', 'authenticator', 'supabase_auth_admin', 'supabase_storage_admin')";
export function statsCapture(db) {
  let stats;
  return async (fn) => {
    stats ??= (await db.query("SELECT quote_ident(n.nspname) AS s FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE extname = 'pg_stat_statements'")).rows[0]?.s;
    if (!stats) throw new Error("The pg_stat_statements extension is missing in the local Supabase database.");
    await db.query(`SELECT ${stats}.pg_stat_statements_reset()`);
    const value = await fn();
    const { rows } = await db.query(`SELECT s.query AS sql, r.rolname AS role, s.calls::int AS count, s.total_exec_time AS ms, s.rows::int AS rows
      FROM ${stats}.pg_stat_statements s JOIN pg_roles r ON r.oid = s.userid WHERE r.rolname IN ${ROLES}`);
    return { value, totals: rows };
  };
}

// Makes the test account in the throwaway Supabase, already confirmed, so no email is sent.
export async function supabaseAccount(supabase, { email, password }) {
  const r = await fetch(`${supabase.url}/auth/v1/admin/users`, { method: "POST", headers: { apikey: supabase.service, authorization: `Bearer ${supabase.service}`, "content-type": "application/json" }, body: JSON.stringify({ email, password, email_confirm: true }) });
  const answer = await r.text();
  if (!r.ok && !/already|exists/i.test(answer)) throw new Error(`Could not create the test account: ${answer.slice(0, 200)}`);
}

export async function supabaseLogin(supabase, { email, password }) {
  const r = await fetch(`${supabase.url}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: supabase.anon, "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
  const session = await r.json();
  if (!r.ok) throw new Error(`Supabase sign-in returned ${r.status}: ${session.msg ?? session.message ?? session.error_description ?? ""}. If seed.sql already creates this account, use the password it sets there.`);
  // The cookie that @supabase/ssr reads, split into parts the way it does.
  const name = `sb-${new URL(supabase.url).hostname.split(".")[0]}-auth-token`, value = "base64-" + Buffer.from(JSON.stringify(session)).toString("base64url");
  const parts = value.match(/.{1,3180}/g);
  return { token: session.access_token, cookie: parts.length === 1 ? `${name}=${value}` : parts.map((p, i) => `${name}.${i}=${p}`).join("; ") };
}
