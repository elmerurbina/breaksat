// Anthropic's directory accepts only text and images from organizations that are not Verified. This keeps directory-plugin/ that way.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), ".."), plugin = path.join(root, "directory-plugin");
const files = fs.readdirSync(plugin, { recursive: true }).map((f) => f.replaceAll("\\", "/")).filter((f) => fs.statSync(path.join(plugin, f)).isFile()).sort();
const read = (file) => fs.readFileSync(path.join(root, file), "utf8").replaceAll("\r\n", "\n");

test("the directory plugin holds only the allowed files", () => {
  assert.deepEqual(files, [".claude-plugin/icon.png", ".claude-plugin/plugin.json", "LICENSE", "README.md", "skills/breaksat/SKILL.md", "skills/breaksat/references/fixes.md"]);
});

test("its text has no installs, downloads, programs or variables with secrets", () => {
  for (const file of files.filter((f) => !f.endsWith(".png"))) {
    const text = read("directory-plugin/" + file);
    assert.doesNotMatch(text, /^#!|\0/, file);
    assert.doesNotMatch(text, /\b(npx|npm|pnpm|yarn|bunx?|deno|pip|uvx?|brew|curl|wget|docker|git clone)\b/i, file);
    assert.doesNotMatch(text, /\$\{?[A-Za-z_]|(^|\s)@\w|postgres(ql)?:\/\/|!`|(?<!Next)\.(m?js|ts|py|sh)\b/m, file);
  }
});

test("it stays the same as the rest of the project", () => {
  assert.equal(read("directory-plugin/skills/breaksat/references/fixes.md"), read("skills/breaksat/references/fixes.md"));
  assert.equal(JSON.parse(read("directory-plugin/.claude-plugin/plugin.json")).version, JSON.parse(read("package.json")).version);
  assert.equal(read("directory-plugin/LICENSE"), read("LICENSE"));
});
