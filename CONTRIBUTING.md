# Contributing

You need Node 20.11+ and Docker.

```
docker run -d --name breaksat-dev-pg -e POSTGRES_PASSWORD=breaksat -p 127.0.0.1:55440:5432 postgres:17-alpine
```

```
BREAKSAT_TEST_DB=postgres://postgres:breaksat@127.0.0.1:55440/postgres npm test
```

Without `BREAKSAT_TEST_DB`, only the tests that need no database run.

- The skill has no build step and nothing to install. The tests use the npm package `pg` as an independent client (`test/vendor`); it is not part of the skill.
- Add a test for each fix. `test/fixture` is a small app with awkward tables and slow pages.
- Never loosen the safety rules: only databases on this computer, only GET, only databases breaksat created itself.
- Keep words in the report simple. Many readers are not database experts.
- `directory-plugin` is a version with instructions only, for places that do not accept programs. Keep `fixes.md` and the version number the same in both.
