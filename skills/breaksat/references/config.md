# Configuration

`breaksat.config.json`, in the project root:

```json
{
  "name": "My shop",
  "app": {
    "build": "npx --no-install next build",
    "start": "npx --no-install next start -p {port}",
    "port": 4310,
    "ready": "/api/health",
    "databaseEnv": ["DATABASE_URL"],
    "env": { "OPENAI_API_KEY": "not-used" }
  },
  "database": {
    "server": "postgres://postgres:postgres@127.0.0.1:5432/postgres",
    "setup": ["npx --no-install prisma migrate deploy", "npx --no-install prisma db seed"]
  },
  "scale": {
    "unit": "orders",
    "sizes": [1000, 10000, 100000],
    "tables": { "customers": 0.1, "orders": 1, "order_items": 3 },
    "hot": ["orders.customer_id"],
    "columns": { "customers.phone": "'+1555' || lpad(g::text, 7, '0')" }
  },
  "login": { "path": "/api/login", "body": { "email": "demo@example.test", "password": "demo" } },
  "endpoints": [
    { "name": "Orders list", "path": "/api/orders" },
    { "name": "Order details", "path": "/orders/{id}", "params": { "id": "SELECT id FROM orders ORDER BY id LIMIT 1" } }
  ],
  "budgetMs": 1000,
  "load": { "users": [1, 5, 10, 25, 50], "seconds": 3 }
}
```

## app
- `start`: runs the production build and keeps running. `{port}` is replaced. If the app reads its port from a variable instead, set `"portEnv": "PORT"`.
- `ready`: a path that answers once the app is up.
- `databaseEnv`: every variable that holds the connection string. Prisma projects often have two, such as `DATABASE_URL` and `DIRECT_URL`. If one is missed, the app uses its normal database and the report shows 0 queries.
- Apps that want the address in parts, or with options, use an object: `{ "DB_HOST": "{host}", "DB_PORT": "{port}", "DB_NAME": "{database}", "DB_USER": "{user}", "DB_PASSWORD": "{password}" }` or `{ "DATABASE_URL": "{url}?sslmode=disable" }`.
- **App in Docker:** set `"databaseHost": "host.docker.internal"`, start it with `docker run --rm --name my-test -p 127.0.0.1:{port}:3000 -e DATABASE_URL my-image`, and set `"stop": "docker rm -f my-test"`. That works with Docker Desktop (Windows, macOS). On Linux, use `--network host`, leave `databaseHost` out, and make the app listen on `{port}`. List every variable with `-e NAME`, because containers don't inherit them.

## database
- `server`: any existing database on a local Postgres server, used only to create the temporary one. The user needs permission to create databases.
- `setup`: runs against the empty temporary database. It should create the tables **and a few realistic rows** in every table you will grow, including the test login. New rows copy their values from these, so statuses, prices and check rules stay valid. With an empty table, values are invented and may break rules.
- A step is a command, `{ "sql": "..." }` or `{ "sqlFile": "db/schema.sql" }`.
- The connection must work without SSL. Remove `sslmode=require` for the test.

## scale
- `sizes`: at least two. Use the size expected in a year and ten times less. Start small while setting up.
- `tables`: rows per unit. A table that is not listed keeps only its setup rows. Names are case-sensitive (`"User"` in Prisma is `User` here).
- `hot`: link columns where a few parents get most of the rows. The rows made by `setup` become the busiest, so the test login gets a realistic heavy account.
- `columns`: an SQL value for columns the tool can't guess. `g` is the row number.
- `links`: for schemas without foreign keys (Prisma `relationMode`, many older apps): `{ "events.session_id": "sessions.id" }`. Without it, new rows point at the setup rows only.
- `copy`: a column that must repeat a value from its parent: `{ "events.website_id": "session_id.website_id" }` means "take `website_id` from the session this row links to". Use it wherever two columns must agree, or pages will show impossible data.
- Tables outside `public` are written `schema.table`, such as `auth.users`.
- `triggers: false` switches triggers and foreign key checks off while rows are added. Use it when a trigger creates the same rows you are growing.

## login
Sends the request once and keeps the cookies. Use `form` instead of `body` for form data. For a fixed token, use `"headers": { "authorization": "Bearer test" }` at the top level. Use only test accounts.

- **Hidden form token (CSRF):** `{ "path": "/login", "form": { ... }, "csrf": { "field": "csrfmiddlewaretoken" } }`. Add `"page"` if the form is on another address and `"header"` if the token must also be sent as a header.
- **Token in the answer:** `{ "path": "/api/login", "body": { ... }, "token": { "field": "user.token", "prefix": "Bearer " } }`.
- **Anything else** (Next.js server actions, hosted sign-in): `{ "command": "node make-session.mjs" }`. The script gets the app's variables and prints headers as JSON: `{ "cookie": "session=..." }`. Sign the session the way the app does.

## Supabase
```json
{
  "database": { "supabase": true },
  "login": { "supabase": { "email": "demo@example.test", "password": "demo12345" } },
  "scale": { "unit": "messages", "sizes": [1000, 10000, 100000], "triggers": false,
             "tables": { "auth.users": 0.05, "profiles": 0.05, "messages": 1 } },
  "endpoints": [{ "name": "Messages", "api": "supabase", "path": "/rest/v1/messages?select=*&order=created_at.desc" }]
}
```
- Needs the Supabase program, either in the project (`supabase` package) or installed on the computer. breaksat does not download it.
- The first run downloads about 1.5 GB of Docker images; warn the user.
- Copies `supabase/` (not its `.env` files) and starts a second Supabase with its own name and ports. The user's local data is not touched. Migrations and `seed.sql` run as usual, and the test account is created for you.
- `"api": "supabase"` calls the Supabase API directly, as `supabase-js` does in the browser. Turn each important `.from(...).select(...)` in the code into its address: `.eq("id", 1)` is `id=eq.1`. If every endpoint is like this, leave `app` out.
- For pages of the app itself, give it the temporary addresses: `"databaseEnv": { "NEXT_PUBLIC_SUPABASE_URL": "{supabaseUrl}", "NEXT_PUBLIC_SUPABASE_ANON_KEY": "{supabaseAnonKey}", "SUPABASE_SERVICE_ROLE_KEY": "{supabaseServiceKey}" }`. Next.js puts `NEXT_PUBLIC_` values into the build, so set `app.build` and build again afterwards for normal use.
- The API returns at most `max_rows` rows (1,000 by default), so a list without a limit silently loses rows instead of getting slower.

## endpoints
GET only. `params` are SQL queries that return one value, run again at every size.

## load
Runs at the middle size, for `seconds` at each number of visitors. Set `"load": false` to skip it.

## Problems
| What you see | Usual cause |
|---|---|
| 0 queries | A connection variable is missing from `databaseEnv`, or the page is cached or built ahead of time |
| Error 401 or a redirect | Login or cookie names |
| "Could not add rows" | A rule the tool can't guess: add the column to `scale.columns` |
| Fewer rows than planned | A unique rule across several columns: grow the parent tables too |
| Everything is slow, even the control page | Dev server, or another heavy program running |
