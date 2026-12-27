# breaksat

**Find out where your app breaks before your users do.**

*"My app **breaks at** 51,000 orders."* An agent skill for Claude Code and other tools that support Agent Skills. It fills a temporary Postgres database with more and more data, calls your pages at each size and with many visitors at once, counts every query, and writes a report you can share: graphs, the exact code to optimize, and proof that the fix worked.

Ask your agent: *"Is this app ready to launch?"* or *"What will get slow when we have 100,000 orders?"*

![The top of a breaksat report for the demo shop](examples/report.jpg)

## Install

In your project folder, for Claude Code:

```
npx breaksat
```

For Cursor, Codex and other agents (it asks which one you use):

```
npx skills add elmerurbina/breaksat
```

Add `--global` to either one to use breaksat in all your projects.

<details><summary>Other ways</summary>

- **Claude Code plugin:** `/plugin marketplace add elmerurbina/breaksat`, then `/plugin install breaksat@breaksat`
- **Straight from GitHub:** `npx github:elmerurbina/breaksat`
- **By hand:** copy the folder `skills/breaksat` into your agent's skills folder

</details>

Nothing else to install. You need Node 20.11+ and Postgres on your own computer (Docker is fine).

## What you get

| | |
|---|---|
| **The breaking point** | The number of rows at which each page passes your time limit |
| **The cause** | One query per row, missing indexes, lists without a limit, slow loops, repeated questions, oversized answers |
| **The code** | The lines responsible, next to a suggested fix |
| **The proof** | The same test after the fix, including whether the answer stayed the same |

## Demo result

[examples/shop](examples/shop) is a small Next.js shop with five common mistakes. Measured on one development computer with 100,000 orders:

| Page | Before | After |
|---|---|---|
| Top products report | 3.8 s | 28 ms |
| Orders list | 408 ms, 101 queries | 4 ms, 3 queries |
| Product list | 3.5 MB per response | one page of 50 |
| 50 visitors at once, 10,000 orders | 95% within 2.8 s | 95% within 85 ms |

See the [full report](examples/sample-report.html) (download it and open it in a browser).

## Tested on real apps

| App | Built with | Largest test | What breaksat found |
|---|---|---|---|
| [RealWorld API](https://github.com/gothinkster/node-express-realworld-example-app) | Express, Prisma | 100,000 articles | Comments took 3.9 s because one filter searched a long list again for every row. Fixed in a local copy: 55 ms, same rows |
| [Healthchecks](https://github.com/healthchecks/healthchecks) | Django, in Docker | 5,000 checks in one project | The checks page has no paging: 1.3 s and 10 MB |
| [SaaS starter](https://github.com/nextjs/saas-starter) | Next.js, Drizzle | 100,000 users | Fast. The same user is loaded up to three times per page |
| [Miniflux](https://github.com/miniflux/v2) | Go, in Docker | 100,000 entries | Fast on every page tested |
| [Umami](https://github.com/umami-software/umami) | Next.js, Prisma, in Docker | 1,000,000 page views | Fast on every page tested |
| [Supabase Slack clone](https://github.com/supabase/supabase/tree/master/examples/slack-clone/nextjs-slack-clone) | supabase-js | 100,000 messages | Fast, but messages are found by reading the whole table |

These numbers show that breaksat works with different kinds of apps. They come from made-up data on one computer and are not a judgement of the projects.

## Try the demo

```
docker run -d --name breaksat-demo-pg -e POSTGRES_PASSWORD=breaksat -p 127.0.0.1:55440:5432 postgres:17-alpine
cd examples/shop
npm install
node ../../skills/breaksat/scripts/breaksat.mjs run --label before
node ../../skills/breaksat/scripts/breaksat.mjs report
```

## Is it safe?

- It creates its own database and deletes it at the end. Your data is not touched.
- It refuses databases on other computers, so it cannot overload production.
- It sends only GET requests, plus the login you set up.
- It changes your code only after you agree.
- It sends nothing to anyone: no accounts, no statistics, and it downloads no programs. For Supabase projects, the Supabase program itself may download its Docker images.
- It runs only your project's own commands, the ones in `breaksat.config.json`.

The app does run with its normal settings, so use dummy keys for paid services. More in [SECURITY.md](SECURITY.md) and [PRIVACY.md](PRIVACY.md).

## Limits

- Postgres only, including Supabase. GET requests only.
- For the Supabase API, query plans are estimates and repeated questions cannot be seen.
- Query counts and growth carry over to production. Exact times and visitor numbers do not.
- It does not test security. [Strix](https://github.com/usestrix/strix) and [Shannon](https://github.com/KeygraphHQ/shannon) do.

## License

[MIT](LICENSE). To help, see [CONTRIBUTING.md](CONTRIBUTING.md).
