import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), ".."), json = (file) => JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));

test("installs, updates, and never replaces something else", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "breaksat-install-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, "home"), bin = (...args) => spawnSync(process.execPath, [path.join(root, "cli/breaksat.mjs"), ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, HOME: home, USERPROFILE: home } });
  const skill = path.join(dir, ".claude/skills/breaksat");
  assert.match(bin().stdout, /^Installed/);
  const tool = spawnSync(process.execPath, [path.join(skill, "scripts/breaksat.mjs"), "help"], { cwd: dir, encoding: "utf8" });
  assert.equal(tool.status, 0, tool.stderr); // the copy works on its own
  fs.writeFileSync(path.join(skill, "old.txt"), "");
  assert.match(bin().stdout, /^Updated/); assert.ok(!fs.existsSync(path.join(skill, "old.txt")));
  assert.equal(bin("--global").status, 0); assert.ok(fs.existsSync(path.join(home, ".claude/skills/breaksat/SKILL.md")));
  fs.mkdirSync(path.join(dir, "other/breaksat"), { recursive: true }); fs.writeFileSync(path.join(dir, "other/breaksat/mine.txt"), "keep");
  const refused = bin("--dir", "other");
  assert.equal(refused.status, 1); assert.match(refused.stderr, /Nothing was changed/); assert.ok(fs.existsSync(path.join(dir, "other/breaksat/mine.txt")));
  assert.equal(bin("--dir").status, 1); assert.equal(bin("--help").status, 0);
  assert.match(bin("check").stderr, /breaksat.config.json was not found/);
});

test("the version is the same everywhere", () => {
  const { version } = json("package.json");
  assert.equal(json(".claude-plugin/plugin.json").version, version);
  assert.match(fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8"), new RegExp(`^## ${version.replaceAll(".", "\\.")}$`, "m"));
});
