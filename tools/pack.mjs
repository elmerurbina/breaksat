// Makes the files that marketplaces ask for, in dist/. Run with: npm run pack
//   breaksat.skill        the skill as it is, for uploads
//   breaksat-agensi.zip   for marketplaces that run each script alone, without the files beside it
import fs from "node:fs";
import path from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), ".."), skill = path.join(root, "skills/breaksat"), dist = path.join(root, "dist");
const read = (file) => fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n");
const { version } = JSON.parse(read(path.join(root, "package.json")));

// Joins a script and everything it imports into one readable file. Each module keeps its own names inside a function.
function join(entry, replace = {}) {
  const builtins = new Map(), done = new Map(), parts = [];
  const add = (file, isEntry) => {
    let code = isEntry && replace.code ? replace.code : read(file); const names = [];
    code = code.replace(/^import (.+) from "(.+)";\n/gm, (_, what, from) => {
      if (from.startsWith("node:")) { builtins.set(from, (builtins.get(from) ?? new Set()).add(what)); return ""; }
      if (replace[from]) return replace[from] + "\n";
      const target = path.join(path.dirname(file), from);
      if (!done.has(target)) add(target);
      return `const ${what} = ${done.get(target)};\n`;
    });
    if (/^import /m.test(code)) throw new Error(`${file} has an import this tool cannot join.`);
    if (isEntry) return void parts.push(code.replace(/^#!.*\n/, ""));
    code = code.replace(/^export ((?:async )?(?:function|const) (\w+))/gm, (_, rest, name) => (names.push(name), rest));
    const name = path.basename(file, ".mjs") + "Part"; done.set(file, name);
    parts.push(`// ----- ${path.basename(file)} -----\nconst ${name} = (() => {\n${code.trimEnd()}\nreturn { ${names.join(", ")} };\n})();\n`);
  };
  add(entry, true);
  const head = [...builtins].flatMap(([from, set]) => {
    const all = [...set], named = [...new Set(all.filter((x) => x[0] === "{").flatMap((x) => x.slice(1, -1).split(",").map((y) => y.trim())))];
    return [...all.filter((x) => x[0] !== "{").map((x) => `import ${x} from "${from}";`), ...(named.length ? [`import { ${named.join(", ")} } from "${from}";`] : [])];
  });
  return [...head, "", ...parts].join("\n");
}

function zip(file, entries) { // [name, text]; fixed dates, so the same input gives the same file
  const local = [], central = []; let offset = 0;
  for (const [name, text] of entries) {
    const raw = Buffer.from(text), data = deflateRawSync(raw), title = Buffer.from(name), h = Buffer.alloc(26);
    h.writeUInt16LE(20, 0); h.writeUInt16LE(0x0800, 2); h.writeUInt16LE(8, 4); h.writeUInt16LE(0x21, 8);
    h.writeUInt32LE(crc32(raw), 10); h.writeUInt32LE(data.length, 14); h.writeUInt32LE(raw.length, 18); h.writeUInt16LE(title.length, 22);
    const place = Buffer.alloc(14); place.writeUInt32LE(offset, 10);
    central.push(Buffer.from("PK\x01\x02\x14\0", "latin1"), h, place, title);
    local.push(Buffer.from("PK\x03\x04", "latin1"), h, title, data); offset += 30 + title.length + data.length;
  }
  const list = Buffer.concat(central), end = Buffer.alloc(22);
  end.write("PK\x05\x06", "latin1"); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(list.length, 12); end.writeUInt32LE(offset, 16);
  fs.writeFileSync(file, Buffer.concat([...local, list, end]));
}

function change(text, pairs) {
  for (const [from, to] of pairs) { if (!text.includes(from)) throw new Error(`SKILL.md no longer contains: ${from}`); text = text.replaceAll(from, to); }
  return text;
}

const files = fs.readdirSync(skill, { recursive: true }).filter((f) => fs.statSync(path.join(skill, f)).isFile()).map((f) => f.replaceAll("\\", "/")).sort();
fs.mkdirSync(path.join(dist, "agensi/scripts"), { recursive: true }); fs.mkdirSync(path.join(dist, "agensi/references"), { recursive: true });
zip(path.join(dist, "breaksat.skill"), files.map((f) => ["breaksat/" + f, read(path.join(skill, f))]));

const scripts = path.join(skill, "scripts"), alone = {
  "SKILL.md": change(read(path.join(skill, "SKILL.md")).replace(/^metadata:\n(?: .*\n)+/m, `version: ${version}\n`), [
    ["`<skill>` below is the folder that contains this file.", "This skill has two scripts, and each one works alone. Write `scripts/breaksat-measure.mjs` and `scripts/breaksat-report.mjs`, unchanged, to a temporary folder outside the project, called `<temp>` below. Every step uses them again, so remove them only when all the work is finished."],
    ['node "<skill>/scripts/breaksat.mjs" run', 'node "<temp>/breaksat-measure.mjs" run'],
    ['node "<skill>/scripts/breaksat.mjs" report', 'node "<temp>/breaksat-report.mjs"'],
  ]),
  "scripts/breaksat-measure.mjs": join(path.join(scripts, "breaksat.mjs"), { "./lib/report.mjs": 'const writeReport = () => { throw new Error("Use breaksat-report.mjs to write the report."); };' }),
  "scripts/breaksat-report.mjs": join(path.join(scripts, "report.mjs"), { code: `// breaksat: writes .breaksat/report.html from the measurements and findings.
import path from "node:path";
import { writeReport } from "./lib/report.mjs";
const args = process.argv.slice(2), flag = (name, fallback) => { const i = args.indexOf("--" + name); return i < 0 ? fallback : args[i + 1]; };
try { console.log("Report: " + writeReport({ dir: ".breaksat", before: flag("before", "before"), after: flag("after"), findings: flag("findings", path.join(".breaksat", "findings.json")) })); }
catch (error) { console.error("breaksat: " + error.message); process.exitCode = 1; }
` }),
};
for (const f of files.filter((f) => f.startsWith("references/"))) alone[f] = read(path.join(skill, f));
if (/<skill>|breaksat\.mjs/.test(alone["SKILL.md"])) throw new Error("SKILL.md still points to a file that is not in the package.");
for (const [name, text] of Object.entries(alone)) fs.writeFileSync(path.join(dist, "agensi", name), text);
zip(path.join(dist, "breaksat-agensi.zip"), Object.entries(alone));
for (const f of ["breaksat.skill", "breaksat-agensi.zip"]) console.log(`dist/${f}  ${(fs.statSync(path.join(dist, f)).size / 1000).toFixed(0)} kB`);
