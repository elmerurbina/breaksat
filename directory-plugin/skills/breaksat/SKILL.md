---
name: breaksat
description: Find out where a web app will break before real users do. Tests the app against a temporary Postgres database with 1,000, 10,000 and 100,000 rows, times each page, counts its SQL queries, links each slowdown to the exact code and proves the fix by measuring again. Use whenever someone asks if an app is ready to launch, will scale, or can handle more users or data; when pages load slowly or something works locally but is slow in production; when looking for N+1 queries, missing indexes, wasteful calls or business logic that does too much work; or when they want a performance report, even if they don't say "load test". For apps on Postgres (Next.js, Prisma, Drizzle, Express, Django, Rails, Go). Not for security testing.
---

# breaksat

Apps are built against ten rows, where everything is fast. Find the size at which each page stops being fast, explain which code causes it, and prove the fix. Measure; do not guess from reading the code alone.

## Rules that protect the user

- Use only a Postgres server on this computer. Check the host in the connection address before every step that writes. A test like this can take a production system down, so stop if the host is anything else.
- Work in a new database called `breaksat_test`. Never add rows to the user's own database. If `breaksat_test` already exists, ask before replacing it.
- Before starting, tell the user what you will create and start, and wait for a yes.
- Send only GET requests to the app, plus the login of a test account.
- The app runs with its normal settings. If a tested page calls a paid or outside service (AI, email, payments), give the app a dummy key for it or leave the page out.
- If there is no access to the project or no local Postgres, say so. Then offer to review the code only, and mark every finding as "read, not measured".

## 1. Prepare

Read the project first: start and build commands, schema, migrations, seed script, routes and login. Agree with the user on:

- **Pages:** the ones people use most, plus lists, search, reports and exports. Add one simple page as a control. If it is also slow, suspect the setup, not the code.
- **Sizes:** the size expected in a year, ten times less, and a hundred times less.
- **Proportions:** if a customer has about 10 orders, make one customer for every 10 orders. Say what you assumed.
- **Limit:** one second for each page, unless the user has another number.

Create the database, and switch on its query log before the app connects. This setting affects only this database and needs an administrator account:

```sql
CREATE DATABASE breaksat_test;
ALTER DATABASE breaksat_test SET log_min_duration_statement = 0;
```

Run the project's own migrations and seed script against it. Confirm in the database that the tables arrived there and not somewhere else.

## 2. Grow the data

Add rows inside Postgres, parents before children. Copy values from the seeded rows, so statuses, prices and rules stay valid. Choose parents by a formula instead of `random()`, so every run gives the same data:

```sql
INSERT INTO customers (email, name, country)
SELECT 'user' || g || '@example.test', 'Customer ' || g, (ARRAY['ES','MX','US'])[1 + g % 3]
FROM generate_series(6, 100) g;

INSERT INTO orders (customer_id, status, total_cents, created_at)
SELECT 1 + floor(power((g * 7919 % 1000) / 1000.0, 2) * 100)::int,
       (ARRAY['pending','paid','shipped'])[1 + g % 3], 1000 + g % 5000,
       date_trunc('day', now()) - (g % 365) * interval '1 day'
FROM generate_series(21, 1000) g;

ANALYZE;
```

The square in the formula gives a few parents most of the rows, as in real life. Give the test login one of those busy accounts. Spread dates over a year. After each size, run `ANALYZE` and check the row counts.

Continue the numbers where the last size ended, instead of starting again.

## 3. Measure

Use the production build. Development servers are several times slower and hide the real pattern. Start the app with every variable that holds the database address pointing to `breaksat_test`.

For each size and each page:

1. Call it once and throw that time away.
2. Call it five times, one after another, and keep the middle time, the size of the answer, and the status. Check that the answer is the real page and not a login or error page.
3. Call it once more and read the server's log for that moment. Count the lines that contain `execute` or `statement:`, and leave out the ones with `parse` or `bind`. Add up their times. If the count is zero, the app is using another database or a cache.
4. Stop testing a page that needs more than 20 seconds.

Save the answers of the largest size, to compare them after a fix. Do not run other heavy work at the same time.

The page breaks between the last size under the limit and the first size over it. Report that range, for example "between 10,000 and 100,000 orders". Do not guess beyond the largest size you tested.

For the slowest queries, look at the plan. Use it only with SELECT, because it runs the query:

```sql
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM orders WHERE customer_id = 1 ORDER BY created_at DESC LIMIT 20;
```

## 4. Find the cause in the code

Open the route, follow it to the query, and confirm the cause.

| What you measured | Look for |
|---|---|
| Many queries, more when the list is longer | A query inside a loop, or an ORM relation loaded one row at a time |
| `Seq Scan` that reads many rows and keeps few | A filter, join or sort column without an index |
| `SubPlan` or `Materialize` that repeats | `OR` between two subqueries or relation filters, often written by an ORM |
| Rows and answer size grow with the data | A list without a limit, or rows loaded only to be counted or summed |
| The page is slow and the database is fast | Loops inside loops, or sums the database could do |
| The same query with the same values, several times | The user, settings or permissions loaded again and again |
| A large answer for a small screen | Columns or rows the screen never shows |

Then read the same routes for wasteful business logic that numbers cannot show: work done before checking whether it is needed, results recalculated on every request that rarely change, and slow outside calls that the visitor has to wait for. [references/fixes.md](references/fixes.md) has patterns and their traps.

If something looks bad but makes no difference, say so instead of reporting it as a problem.

## 5. Report

Write `breaksat-report.md` in the project, for someone who has not seen the code:

1. One sentence with the result, such as "The orders page breaks between 10,000 and 100,000 orders".
2. A table with each page: time and number of queries at every size, and where it breaks.
3. Each finding, the most serious first: what happens, why, the file and lines, the current code, the suggested code, and "measured" or "read".
4. What was assumed, and that the times come from one computer with made-up data.

Leave out passwords, keys and real customer data. Ask before changing any code.

## 6. Fix and prove it

Fix the most serious problem first. Add indexes as a migration in the project's own style. Build again, measure the same pages at the same sizes, and add the new numbers next to the old ones.

Compare the new answers with the saved ones. If only the order is different, the query has no `ORDER BY`, so its order was never guaranteed. If the content is different, either that was the purpose, such as adding pages to a list, or the fix broke something. Run the project's own tests too. If a fix made no real difference, say so and undo it.

## 7. Clean up

Stop the app you started. Ask the user, then remove the test database, and only that one:

```sql
DROP DATABASE breaksat_test;
```

Query counts and growth carry over to production. Exact times do not, so never promise that the app "will handle" a number of users.
