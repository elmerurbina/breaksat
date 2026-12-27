<div align="center">

<img src=".github/logo.svg" width="112" alt="breaksat logo: a rising line that breaks at the limit">

# breaksat

**Find out where your app breaks before your users do.**

[![npm](https://img.shields.io/npm/v/breaksat?color=38bdf8)](https://www.npmjs.com/package/breaksat) [![tests](https://github.com/elmerurbina/breaksat/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/elmerurbina/breaksat/actions/workflows/test.yml) [![Agensi](https://img.shields.io/badge/Agensi-breaksat-38bdf8)](https://www.agensi.io/skills/breaksat) [![license](https://img.shields.io/badge/license-MIT-38bdf8)](LICENSE)

[Install](#install) · [Use it](#use-it) · [What it finds](#what-it-finds) · [Real apps](#tested-on-real-apps) · [Is it safe?](#is-it-safe)

</div>

Your app is fast with 10 rows of data. What happens with 100,000?

breaksat is a skill for Claude Code, Cursor, Codex and other AI agents. It fills a temporary database with more and more data, calls your pages at each size, and shows **where your app breaks, the code that causes it, and proof that the fix works**.

![The top of a breaksat report: the demo shop slows down at about 49,000 orders, and holds at 100,000 after the fixes](examples/report.jpg)

The [demo shop](examples/shop) with 100,000 orders, before and after the fixes that breaksat led to:

| | Before | After |
|---|---|---|
| Sales report page | **3.8 s** | **28 ms** |
| Orders page | 101 queries | 3 queries |
| Product list | 3.5 MB | 3 KB, one page of 50 |

## Install

You need [Node.js](https://nodejs.org) 20.11 or newer, and Postgres on your own computer (Docker is fine).

### Claude Code

Open a terminal **in your project folder** and run:

```
npx breaksat
```

Then start Claude Code in that folder. If it was already open, close it and open it again. To check that it worked, type `/breaksat`: it should appear in the list.

To have it in all your projects, run this instead:

```
npx breaksat --global
```

<details>
<summary><b>Or install it as a plugin, from inside Claude Code</b></summary>

<br>

Type these two lines in Claude Code, one after the other:

```
/plugin marketplace add elmerurbina/breaksat
```

```
/plugin install breaksat@breaksat
```

Installed this way, its name in the list is `/breaksat:breaksat`. Choose one way or the other, not both.

</details>

### Cursor, Codex, Copilot, Gemini CLI and others

In your project folder:

```
npx skills add elmerurbina/breaksat
```

It asks which agent you use and puts the skill in the right place.

### Agensi

breaksat is free on **[Agensi](https://www.agensi.io/skills/breaksat)**, a marketplace of skills for AI agents. You need an Agensi account.

1. [Connect your agent to Agensi](https://www.agensi.io/docs/mcp-setup). You do this only once.
2. Ask your agent: *"Use the Breaksat skill from Agensi. Is this app ready to launch?"*

### Claude's plugin directory

Search for **breaksat** in the [directory](https://claude.ai/directory) and add it. That version has only instructions: Claude does the measuring itself, so there are no automatic graphs. For the full version, use one of the ways above.

<details>
<summary><b>Update or remove it</b></summary>

<br>

| Installed with | Update | Remove |
|---|---|---|
| `npx breaksat` | `npx breaksat@latest` | Delete the folder `.claude/skills/breaksat` |
| `npx skills add` | `npx skills update breaksat` | `npx skills remove breaksat` |
| Claude Code plugin | `claude plugin update breaksat@breaksat` | `claude plugin uninstall breaksat@breaksat` |

If you used `--global`, add it to the update command too. The folder is then in your home folder.

</details>

## Use it

Open your agent in the project and ask in your own words:

> Is this app ready to launch?

> What will get slow when we have 100,000 orders?

> Why is the dashboard slow? Find the cause and prove the fix.

Then:

1. **It gets ready.** Your agent reads the project and writes `breaksat.config.json`: how to start the app, which pages to test and how much data to add.
2. **It measures.** breaksat makes a temporary database, fills it step by step, and times every page, also with many visitors at once.
3. **It explains.** You get `.breaksat/report.html`, one file with graphs and the lines of code to fix. You can send it to anyone.
4. **It proves the fix.** After you agree to a change, it measures again and checks that the answers stayed the same.

## What it finds

| Problem | What it means |
|---|---|
| **One query per row (N+1)** | A list of 50 orders asks the database 101 times |
| **Missing indexes** | The database reads the whole table to find a few rows |
| **Lists without a limit** | A page loads everything, and grows forever |
| **Slow code** | Loops inside loops, or sums that the database could do |
| **Repeated questions** | The same user is loaded three times for one page |
| **Oversized answers** | Megabytes of data that the screen never shows |

It works with any web app on **Postgres**, such as Next.js, Prisma, Drizzle, Express, Django, Rails and Go, also in Docker, and with **Supabase** projects.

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

## Is it safe?

- **Your data is not touched.** It creates its own database and deletes it at the end.
- **It cannot overload production.** It refuses databases on other computers.
- **It only reads pages.** It sends GET requests, plus the login of the test account you set up.
- **You decide.** It changes your code only after you agree.
- **It sends nothing to us.** breaksat has no accounts and no statistics, and it downloads no programs. For Supabase projects, the Supabase program itself may download its Docker images.

Your app runs with its normal settings during the test, so use dummy keys for paid services such as email or AI. More in [SECURITY.md](SECURITY.md) and [PRIVACY.md](PRIVACY.md).

## Good to know

- Postgres only, including Supabase, and GET requests only.
- For the Supabase API, query plans are estimates and repeated questions cannot be seen.
- The number of queries and the growth carry over to production. Exact times and visitor numbers do not.
- It does not test security. [Strix](https://github.com/usestrix/strix) and [Shannon](https://github.com/KeygraphHQ/shannon) do.

## Try the demo

<details>
<summary><b>Measure the demo shop yourself</b></summary>

<br>

You need Docker. Run these one by one:

```
git clone https://github.com/elmerurbina/breaksat
cd breaksat/examples/shop
npm install
docker run -d --name breaksat-demo-pg -e POSTGRES_PASSWORD=breaksat -p 127.0.0.1:55440:5432 postgres:17-alpine
node ../../skills/breaksat/scripts/breaksat.mjs run --label before
node ../../skills/breaksat/scripts/breaksat.mjs report
```

Then open `.breaksat/report.html`. When you finish, remove the demo database with `docker rm -f breaksat-demo-pg`.

Or look at a [finished report](examples/sample-report.html): download it and open it in your browser.

</details>

## Help

Something doesn't work, or you have an idea? [Open an issue](https://github.com/elmerurbina/breaksat/issues). To change the code, see [CONTRIBUTING.md](CONTRIBUTING.md).

If breaksat saved you from a slow launch, give it a star ⭐ so more people find it.

[MIT license](LICENSE)
