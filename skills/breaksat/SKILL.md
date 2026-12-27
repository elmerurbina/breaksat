---
name: breaksat
description: Find out where a web app will break before real users do. Grows a throwaway Postgres database to 1,000, 10,000 and 100,000+ rows, calls the app's pages and API routes at each size and with many visitors at once, counts and times every SQL query, then links each slowdown to the exact code and writes a shareable HTML report with graphs, code blocks and before/after proof. Use whenever someone asks if an app is ready to launch, will scale, or can handle more users or data; when pages load slowly, latency is high, or something works locally but is slow in production; when looking for N+1 queries, missing indexes, wasteful calls or business logic that does too much work; or when they want a load test or performance report, even if they don't say "load test". Works with any app on Postgres (Next.js, Prisma, Drizzle, Express, Django, Rails, Go, apps in Docker) and with Supabase projects, including those that only use supabase-js. Not for security testing.
metadata:
  openclaw:
    requires:
      bins: [node]
    homepage: https://github.com/elmerurbina/breaksat
---

# breaksat

Apps are built against ten rows, where everything is fast. This skill finds the size at which each page stops being fast, explains which code causes it, and proves the fix.

`<skill>` below is the folder that contains this file. Run every command from the root of the user's project.

## Before starting

- Needs Node 20.11+ and a Postgres server on this computer (a Docker container is fine). The tool creates its own database there and deletes it afterwards, so the user's development data is never touched. It refuses servers on other machines; don't work around that, because a load test can take a production system down.
- Nothing to install. Supabase projects also need the Supabase program and Docker running: the tool starts a second, separate Supabase and removes it at the end.
- **Not supported:** databases other than Postgres, hosted-only databases with no local copy, and requests other than GET. Say so early instead of producing an empty report.
- The app will run with its normal `.env`. If any tested page calls a paid or outside service (AI, email, payments), override that key with a dummy value in `app.env`, or leave the page out.

## 1. Write the configuration

Read the project first: its start and build commands, schema and migrations, seed script, routes and login. Then write `breaksat.config.json` using [references/config.md](references/config.md).

Choices that decide whether the result means anything:

- **Test the production build**, not the dev server. Dev servers are several times slower and hide the real pattern.
- **Realistic proportions.** If a customer has about 10 orders, customers are 0.1 for each order. Use what the product suggests, and tell the user what you assumed.
- **Pages people use most**, plus reports, exports, search and lists. Include one simple page as a control: if it is also slow, suspect the setup, not the code.
- **An account with plenty of data.** Mark its link column as `hot`, because the busiest customers are the first to have problems.

Add `.breaksat/` to `.gitignore`. Then try the setup with little data:

```
node "<skill>/scripts/breaksat.mjs" run --quick
```

Continue only when every page answers and sends a believable number of queries. A page that fails even with the smallest data is a setup problem: the output shows what the app printed.

## 2. Measure

```
node "<skill>/scripts/breaksat.mjs" run --label before
```

This takes a minute or more, so run it in the background if possible, and don't run other heavy work beside it: that would distort the times. A page that worked with little data and fails with more is a real finding. A page marked "could not be tested" is not: fix the configuration.

## 3. Find the cause in the code

The output lists signals per page. A signal says what happened, not why. Open the route, follow it to the query, and confirm the cause before reporting it.

| Signal | Look for |
|---|---|
| `n+1` | A query inside a loop, or an ORM relation loaded one row at a time |
| `missing-index` | A filter, join or sort column without an index |
| `subquery` | `OR` between two subqueries or relation filters. Often written by an ORM, so read the SQL, not only the code |
| `unbounded` | A list without a limit, or rows loaded only to be counted or summed |
| `app-time` | Nested loops, `find` inside a loop, or sums the database could do |
| `duplicate` | The same user, settings or permission loaded several times per request |
| `waterfall` | Awaits in a row that don't need each other's result |
| `payload` | Columns or rows the screen never shows |

Then read the same routes for wasteful **business logic** that numbers alone can't show: work done before checking whether it is needed, data fetched and thrown away, results recalculated on every request that rarely change, slow outside calls that the visitor has to wait for. [references/fixes.md](references/fixes.md) has patterns and traps.

Signals are leads, not verdicts: measure the fix before you call it one. Queries that run one after another are often needed in that order, and an ORM may split one call into several. For Supabase, plans are estimated and repeated values are unknown, so check the policies (row-level security) as well as the query.

If a signal turns out to be harmless, say why instead of reporting it as a problem.

## 4. Write the findings and the report

Write `.breaksat/findings.json`:

```json
[{
  "title": "The orders page asks the database about each order separately",
  "endpoint": "Orders list",
  "severity": 3,
  "basis": "measured",
  "signals": ["n+1"],
  "why": "The loop sends two queries for every order, so 50 orders need 101 queries.",
  "file": "app/api/orders/route.js",
  "lines": [5, 9],
  "suggestion": "const items = await query(\"... WHERE order_id = ANY($1)\", [ids]);"
}]
```

- `endpoint` must match a name in the configuration. `severity`: 3 fix first, 2 important, 1 worth fixing.
- `basis` is `measured` only when a signal shows the problem. Use `read` for anything you concluded from the code. The report shows readers which is which, and that honesty is what makes it worth sharing.
- Don't paste the current code. The tool copies those lines from the real file and keeps them, so the "before" survives the fix.
- Write titles and reasons for someone who has not seen the code.

```
node "<skill>/scripts/breaksat.mjs" report
```

Open `.breaksat/report.html` for the user and give a short summary: where it breaks, the main cause, and what you would fix first. **Ask before changing their code.**

## 5. Fix and prove it

Fix the most severe problem first. Make index changes as a migration in the project's own style. Then:

```
node "<skill>/scripts/breaksat.mjs" run --label after
node "<skill>/scripts/breaksat.mjs" report --after after
```

Check the "Answer" column in the report. "Same, other order" means the query has no `ORDER BY`, so its order was never guaranteed; add one if the screen depends on it. "Changed" means the JSON is different from before: either you meant that (such as adding pages to a list, which also needs a change on the screen that uses it) or the fix broke something. Run the project's own tests too.

If a fix made no real difference, say so and undo it.

## Honest limits

Times come from one computer with made-up data. Query counts and growth carry over to production; exact milliseconds and visitor numbers do not. Never promise "it will handle N users". Don't guess beyond the largest size tested: run a larger size instead.

The report hides common secret formats, but read the code blocks before the user shares it publicly.

This skill does not test security. If asked, point to tools made for it, such as Strix or Shannon, and only for apps the user owns.
