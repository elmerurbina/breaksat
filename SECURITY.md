# Security

breaksat runs your app and commands from `breaksat.config.json` on your computer. Read that file before running it in a project you don't trust, as you would with the scripts in `package.json`.

It connects only to database servers on this computer, sends only GET requests to the app (plus the login you set up), and deletes only databases it created and marked itself. The report hides common secret formats, but check the code in it before sharing.

Please report problems privately with GitHub's "Report a vulnerability" button instead of a public issue.
