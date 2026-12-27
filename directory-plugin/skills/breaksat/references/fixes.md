# Fixes and their traps

**One query per row (`n+1`).** Collect the ids and ask once: `WHERE id = ANY($1)`, then match with a `Map`. In ORMs: Prisma `include` or `select`, Drizzle `with`, Django `select_related` / `prefetch_related`, Rails `includes`. Trap: joining two lists at once multiplies rows, so load each list separately.

**Missing index.** Put columns compared with `=` first, then the sort column: `(customer_id, created_at DESC)`. Postgres does not index foreign keys by itself. Traps: `lower(email)` needs an index on `lower(email)`; `LIKE '%text%'` needs `pg_trgm`; each index slows writes, so don't add one per column. On a live table use `CREATE INDEX CONCURRENTLY`, outside a transaction.

**A subquery searched for each row (`subquery`).** `id IN (...) OR id IN (...)` can make Postgres go through a long list again and again. Prisma writes this for `OR` between relation filters (`{ OR: [{ author: { demo: true } }, { author: { id } }] }`). Load the few parent ids first and filter with one `IN`, use `UNION`, or load the limited set and filter it in code. An index alone will not help.

**Lists without a limit.** Return one page and continue from the last id (`WHERE id > $1 ORDER BY id LIMIT 50`). `OFFSET` gets slower with every page. This changes the answer, so update the screen that uses it.

**Sums in app code.** Use `GROUP BY`, `count`, `sum`. Traps: `bigint` and `numeric` reach JavaScript as text; check time zones and rounding against the old result.

**Loops inside loops.** Replace `list.find` or `list.includes` inside a loop with a `Map` or `Set` built once.

**Repeated questions.** Load once and pass it down, or share it for one request (React `cache()`). Trap: never keep one user's data in a variable shared by all requests.

**Waiting in line.** `Promise.all` for queries that don't depend on each other. Traps: inside a transaction they share one connection and still run in order; many at once can use up the connection pool.

**Work that rarely changes.** Cache it, with a clear moment when it is refreshed. Include the user or tenant in the key when the answer depends on them. Fix the query first, because a cache only hides a slow one.

**Slow outside calls.** If the visitor doesn't need the result, do it after the response in a job queue. If they do, set a time limit.

**Too many visitors, although each page is fast.** Look for heavy work in app code, which blocks everyone in Node, and for a small connection pool.
