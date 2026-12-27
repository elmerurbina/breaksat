// Grows a throwaway database to each test size. Rows are made inside Postgres and are the same
// on every run, so results before and after a fix can be compared.
const id = (name) => '"' + name.replaceAll('"', '""') + '"';
const lit = (text) => "'" + text.replaceAll("'", "''") + "'";
export const ref = (name) => name.split(".").map(id).join("."); // "orders" or "auth.users"
const own = (name) => `breaksat.${id("o_" + name)}`;
const TIME = /^(timestamp|date)/;
const CREATED = /^(created|updated|inserted|ordered|placed|published|joined)|^(timestamp|date)$/i;

export async function describe(db, scale) {
  const schema = {}, tables = Object.keys(scale.tables);
  for (const name of tables) {
    const { rows: [found] } = await db.query("SELECT to_regclass($1)::oid AS oid", [ref(name)]);
    if (!found.oid) throw new Error(`Table "${name}" is in scale.tables but does not exist after setup. Check the spelling, including capital letters. Write tables outside "public" as schema.table.`);
    const { rows: columns } = await db.query(`
      SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS required,
        a.attidentity <> '' AS identity, a.attgenerated <> '' AS generated, pg_get_expr(d.adbin, d.adrelid) AS "default", t.typtype = 'e' AS enum
      FROM pg_attribute a JOIN pg_type t ON t.oid = a.atttypid LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attrelid = $1 AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`, [found.oid]);
    const { rows: unique } = await db.query(`
      SELECT a.attname AS name FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
      WHERE i.indrelid = $1 AND i.indisunique AND i.indnkeyatts = 1`, [found.oid]);
    const { rows: keys } = await db.query(`
      SELECT CASE WHEN n.nspname = 'public' THEN p.relname ELSE n.nspname || '.' || p.relname END AS parent,
        (SELECT json_agg(json_build_array(a.attname, f.attname) ORDER BY x.i) FROM unnest(c.conkey, c.confkey) WITH ORDINALITY x(child, parent, i)
          JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = x.child JOIN pg_attribute f ON f.attrelid = c.confrelid AND f.attnum = x.parent) AS pairs
      FROM pg_constraint c JOIN pg_class p ON p.oid = c.confrelid JOIN pg_namespace n ON n.oid = p.relnamespace
      WHERE c.conrelid = $1 AND c.contype = 'f' ORDER BY array_length(c.conkey, 1) DESC, c.conname`, [found.oid]);
    schema[name] = { columns, unique: new Set(unique.map((u) => u.name)), keys, copies: new Map(), next: 1 };
  }
  const split = (text) => { const at = text.lastIndexOf("."); return [text.slice(0, at), text.slice(at + 1)]; };
  const column = (full, where) => {
    const [table, name] = split(full);
    if (!schema[table]?.columns.some((c) => c.name === name)) throw new Error(`${where} mentions "${full}", but there is no such column in scale.tables.`);
    return [table, name];
  };
  for (const full of [...(scale.hot ?? []), ...Object.keys(scale.columns ?? {})]) column(full, "scale.hot or scale.columns");
  for (const [child, parent] of Object.entries(scale.links ?? {})) {
    const [table, name] = column(child, "scale.links"), [parentTable, parentColumn] = split(parent);
    schema[table].keys = schema[table].keys.filter((k) => !k.pairs.some(([c]) => c === name)).concat({ parent: parentTable, pairs: [[name, parentColumn]] });
  }
  for (const [child, source] of Object.entries(scale.copy ?? {})) {
    const [table, name] = column(child, "scale.copy"), [link, from] = split(source);
    if (!schema[table].keys.some((k) => k.pairs.some(([c]) => c === link))) throw new Error(`scale.copy: "${table}.${link}" is not a link to another table.`);
    schema[table].copies.set(name, [link, from]);
  }
  return schema;
}

// Parents first, so a child row always has something to point at.
export function order(schema) {
  const done = [], visiting = new Set();
  const visit = (name) => {
    if (done.includes(name) || visiting.has(name)) return;
    visiting.add(name);
    for (const key of schema[name].keys) if (schema[key.parent] && key.parent !== name) visit(key.parent);
    done.push(name);
  };
  Object.keys(schema).forEach(visit);
  return done;
}

export async function prepare(db, schema) {
  await db.query("DROP SCHEMA IF EXISTS breaksat CASCADE");
  await db.query("CREATE SCHEMA breaksat");
  await db.query(`CREATE FUNCTION breaksat.r(g bigint, salt bigint) RETURNS float8 LANGUAGE sql IMMUTABLE AS
    $$ SELECT (hashint8extended(g, salt) & 9007199254740991) / 9007199254740992.0 $$`);
  for (const name of Object.keys(schema))
    await db.query(`CREATE TABLE ${own(name)} AS SELECT row_number() OVER (ORDER BY ctid) AS breaksat_n, * FROM ${ref(name)}`);
}

export async function grow(db, schema, size, scale) {
  const counts = {};
  if (scale.triggers === false) await db.query("SET session_replication_role = replica").catch((e) => { throw new Error(`scale.triggers is false, but the database user may not switch triggers off: ${e.message}`); });
  for (const name of order(schema)) {
    const table = schema[name], target = Math.max(1, Math.round(size * scale.tables[name]));
    let have = await count(db, ref(name));
    for (let round = 0; have < target && round < 8; round++) {
      const from = table.next, to = from + target - have - 1;
      table.next = to + 1;
      const sql = await insertSql(db, name, table, from, to, scale);
      try { await db.query(sql); }
      catch (error) {
        throw new Error(`Could not add rows to "${name}": ${error.message}${error.detail ? " " + error.detail : ""}\n` +
          `Give the column a value in scale.columns, for example { "${name}.${error.column ?? "some_column"}": "'text ' || g" }.`);
      }
      const now = await count(db, ref(name));
      if (now === have) break;
      have = now;
    }
    counts[name] = { rows: have, target };
    await db.query(`ANALYZE ${ref(name)}`);
  }
  if (scale.triggers === false) await db.query("SET session_replication_role = origin");
  for (const name of Object.keys(schema)) await db.query(`VACUUM ANALYZE ${ref(name)}`);
  return counts;
}

const count = async (db, table) => Number((await db.query(`SELECT count(*) AS n FROM ${table}`)).rows[0].n);

async function insertSql(db, name, table, from, to, scale) {
  const originals = await count(db, own(name)), given = new Map(), aliases = new Map(), joins = [];
  if (originals) joins.push(`JOIN ${own(name)} o ON o.breaksat_n = 1 + floor(breaksat.r(g, 1) * ${originals})::bigint`);
  let salt = 1000;
  for (const key of table.keys) {
    salt++;
    const columns = key.pairs.map(([c]) => table.columns.find((x) => x.name === c));
    if (columns.some((c) => given.has(c.name))) continue;
    const required = columns.some((c) => c.required), first = columns[0].name, full = `${name}.${first}`;
    if (columns.every((c) => scale.columns?.[`${name}.${c.name}`])) continue;
    const skip = () => columns.forEach((c) => c.required || given.set(c.name, null));
    if (key.parent === name && !required) { skip(); continue; }
    if (originals && !required && !scale.links?.[full]) { // keep links empty when the app's own rows leave them empty
      const { rows: [share] } = await db.query(`SELECT bool_and(${id(first)} IS NULL) AS empty FROM ${own(name)}`);
      if (share.empty) { skip(); continue; }
    }
    // One-to-one links take each unused parent once. Other links pick a parent at random.
    const once = columns.length === 1 && table.unique.has(first);
    const source = `${ref(key.parent)} p` + (once ? ` WHERE NOT EXISTS (SELECT FROM ${ref(name)} c WHERE c.${id(first)} = p.${id(key.pairs[0][1])})` : "");
    const total = await count(db, source), alias = "k" + salt;
    if (!total) {
      if (required) throw new Error(`"${full}" needs ${once ? "unused " : ""}rows in "${key.parent}", and there are none. Add that table to scale.tables${once ? `, at least as large as "${name}"` : ""}.`);
      skip(); continue;
    }
    const u = `breaksat.r(g, ${salt})`, pick = once ? `g - ${from - 1}` : `1 + floor(${scale.hot?.includes(full) ? `${u} * ${u}` : u} * ${total})::bigint`;
    joins.push(`JOIN (SELECT row_number() OVER (ORDER BY p.ctid) AS breaksat_n, p.* FROM ${source}) ${alias} ON ${alias}.breaksat_n = ${pick}`);
    for (const [c, parentColumn] of key.pairs) { given.set(c, `${alias}.${id(parentColumn)}`); aliases.set(c, alias); }
  }
  for (const [c, [link, column]] of table.copies) given.set(c, aliases.has(link) ? `${aliases.get(link)}.${id(column)}` : null);
  const names = [], values = [];
  for (const column of table.columns) {
    const c = column.name;
    salt++;
    if (column.generated) continue;
    let value = scale.columns?.[`${name}.${c}`] ?? (given.has(c) ? given.get(c) : undefined);
    if (value === null) continue;
    if (value === undefined) {
      if (column.identity || /^nextval\(/.test(column.default ?? "")) continue;
      value = table.unique.has(c) ? uniqueValue(column, name, originals) : plainValue(column, salt, originals);
    }
    if (value === undefined) continue;
    names.push(id(c)); values.push(value);
  }
  return `INSERT INTO ${ref(name)} (${names.join(", ")}) SELECT ${values.join(", ")}
    FROM generate_series(${from}::bigint, ${to}::bigint) g ${joins.join("\n")} ORDER BY g ON CONFLICT DO NOTHING`;
}

function uniqueValue(column, table, originals) {
  const { name, type, required } = column, size = Number(type.match(/\((\d+)\)/)?.[1] ?? Infinity);
  if (type === "uuid") return `md5(${lit("breaksat:" + table + ":" + name + ":")} || g)::uuid`;
  if (/char|text/.test(type)) return (/email/i.test(name) && size >= 32 ? "'user' || g || '@example.test'" : size < 12 ? `lpad(to_hex(g), ${size}, '0')` : "'bk' || g") + `::${type}`;
  if (/smallint/.test(type)) return "g";
  if (/int|numeric/.test(type)) return "1000000 + g";
  if (!required) return undefined;
  if (originals && /bytea/.test(type)) return "decode(md5('breaksat' || g), 'hex')";
  throw new Error(`"${table}.${name}" must be unique and has type ${type}. Give it a value in scale.columns.`);
}

function plainValue({ name, type, default: fallback, enum: isEnum }, salt, originals) {
  const spread = `(date_trunc('day', now()) - breaksat.r(g, ${salt}) * interval '365 days')::${type}`;
  if (TIME.test(type) && (CREATED.test(name) || /now\(\)|CURRENT_/i.test(fallback ?? ""))) return spread;
  if (originals) {
    if (/^(name|title)$/i.test(name) && type === "text") return `o.${id(name)} || ' ' || g`;
    return `o.${id(name)}`; // copying the app's own rows keeps statuses, prices and rules valid
  }
  if (fallback) return undefined;
  if (isEnum) return `(enum_range(NULL::${type}))[1]`;
  if (/\[\]$/.test(type) || /^json/.test(type)) return `'{}'::${type}`;
  if (type === "uuid") return `md5('breaksat:' || g || ':${salt}')::uuid`;
  if (type === "boolean") return `breaksat.r(g, ${salt}) < 0.5`;
  if (TIME.test(type)) return spread;
  if (type === "interval") return `breaksat.r(g, ${salt}) * interval '1 day'`;
  if (type === "bytea") return `convert_to('breaksat ' || g, 'UTF8')`;
  if (/^(inet|cidr)/.test(type)) return `('10.0.0.0'::inet + (g % 16000000))::${type}`;
  if (/^(small|big)?int|^numeric|^real|^double/.test(type)) {
    const [, precision, digits = 0] = type.match(/\((\d+)(?:,(\d+))?\)/) ?? [];
    return `(1 + floor(breaksat.r(g, ${salt}) * ${precision ? Math.max(1, Math.min(1000, 10 ** (precision - digits) - 2)) : 1000}))::${type}`;
  }
  if (/char|text/.test(type)) return `(${lit(name + " ")} || g)::${type}`;
  return undefined;
}
