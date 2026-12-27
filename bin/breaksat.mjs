#!/usr/bin/env node
// Puts the skill where the agent looks for it. "run", "check" and "report" start the tool directly.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../skills/breaksat", import.meta.url)), args = process.argv.slice(2);
const HELP = `breaksat: find out where your app breaks before your users do.

  (nothing)            Install the skill in this project (.claude/skills)
  --global             Install it for all your projects (~/.claude/skills)
  --dir <folder>       Install it in another agent's skills folder
  run, check, report   Use the tool directly`;

function install(folder) {
  const target = path.join(path.resolve(folder), "breaksat"), existing = fs.lstatSync(target, { throwIfNoEntry: false });
  const file = path.join(target, "SKILL.md"), ours = existing?.isDirectory() && fs.existsSync(file) && /^name: breaksat\r?$/m.test(fs.readFileSync(file, "utf8"));
  if (existing && !ours) throw new Error(`${target} already exists and is not the breaksat skill. Nothing was changed.`);
  if (existing) fs.rmSync(target, { recursive: true });
  fs.cpSync(source, target, { recursive: true });
  console.log(`${existing ? "Updated" : "Installed"} breaksat in ${target}\n\nOpen your agent in the project and ask: "Is this app ready to launch?"`);
}

try {
  if (["run", "check", "report"].includes(args[0])) await import("../skills/breaksat/scripts/breaksat.mjs");
  else if (!args.length) install(".claude/skills");
  else if (args.length === 1 && ["--global", "-g"].includes(args[0])) install(path.join(os.homedir(), ".claude/skills"));
  else if (args.length === 2 && args[0] === "--dir") install(args[1]);
  else { console.log(HELP); if (!["help", "--help", "-h"].includes(args[0])) process.exitCode = 1; }
} catch (error) { console.error(`breaksat: ${error.message}`); process.exitCode = 1; }
