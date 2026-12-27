# breaksat

*"My app **breaks at** 51,000 orders."*

Apps are built with ten rows of data, where everything is fast. breaksat teaches Claude to find the size at which each page of your app gets slow, the code that causes it, and a fix that is proven by measuring again.

Ask Claude Code: *"Is this app ready to launch?"* or *"What will get slow when we have more users?"*

## What Claude does

1. Makes a separate, temporary Postgres database on your computer and fills it with 1,000, 10,000 and 100,000 rows.
2. Starts your app with that database, times each page and counts its database queries.
3. Finds the cause: one query per row, missing indexes, lists without a limit, slow loops, or data nobody uses.
4. Writes a report with the breaking point of each page, the lines of code, and a suggested fix.
5. After you agree, fixes the code, measures again, and checks that the answers stayed the same.

## What you need

Claude Code, a web app that uses Postgres, and a Postgres server on your own computer. It does not work in a chat without access to your project.

## Is it safe?

- This plugin contains only written instructions. It has no programs and no hooks, and it sends nothing to its authors.
- Claude is told to use only a database on your own computer, to make a new one for the test, and to remove only that one.
- Claude asks before it creates the database, changes your code, or removes anything.
- Your app runs with its normal settings, so use dummy keys for paid services such as email or AI.

## Limits

Postgres only. Times come from one computer and do not carry over to production; the number of queries and the growth do. It does not test security.

The project page also has a version with a measuring program and automatic graphs. This plugin does not need it and does not download it.
