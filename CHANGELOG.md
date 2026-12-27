# Changelog

## 1.1.0
- Contains only its own code: the bundled `pg` package was replaced by a small client.
- Never downloads a program. Supabase projects use the Supabase program that is already in the project or on the computer.
- `directory-plugin/` is a version with instructions only, for Anthropic's plugin directory.

## 1.0.0
- Finds the size at which each page gets slow, and the code that causes it.
- Works with apps on Postgres and with Supabase projects, on the computer or in Docker.
- Sign-in by form, hidden form token, token in the answer, Supabase or your own script.
- Checks that a fix did not change the answer.
- Shareable report with before and after.
- Install with one `npx` command.
