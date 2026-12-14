# Roots CLI starter

`roots` signs you in with your Roots account and loads the Roots CLI for you.
The CLI itself is not in this repository. It is served only to signed-in
people with the matching access, and the starter checks the file it loads
against the server's checksum before it runs it.

```sh
brew install rootsenergy/tap/roots && roots start --staging
```

`roots start` opens the browser if sign-in is needed. In a terminal, CLI
0.32.3 and later show the environment, the signed-in account, the case count,
up to five recent cases with stages, a next command and the app entry commands. The columns adapt to
the terminal width. With styling enabled, the case titles are links. Set
`NO_COLOR` or `TERM=dumb` for plain output. Use `roots --help` to see the
starter commands and options without signing in. Redirected
output or `roots start --staging --json` gives one JSON answer on stdout.
Use `roots start --staging --sign-in-only` to check your account without listing
cases. After sign-in, `roots <command> --staging` runs the CLI and keeps it current.
Ask the Roots administrator for a Roots account and Estimate access if needed.

A successful start installs the user-level `roots` skill for Claude Code
(`~/.claude/skills/roots/SKILL.md`) and Codex
(`~/.agents/skills/roots/SKILL.md`). It prints a line on stderr when it installs
or updates a file. Use `roots agents` to see the paths and
`roots agents remove` to remove the starter's copies. Existing skills that
belong to you stay in place. Set `ROOTS_NO_AGENT_SKILL=1` to skip installation.
If a skill cannot be written, the CLI still works and `--debug` shows the reason.

Production is the default. Add `--staging` to any call to use Staging for that
call only, or set `ROOTS_ESTIMATE_TARGET=staging` for one terminal session.
Nothing is remembered between calls. Production is not yet open for the CLI;
until then the starter names the Staging call (`TARGET_CLOSED` in JSON).

If something fails, the terminal answer points to
`roots-starter-last-run.log` in the temporary folder. Real failures show a
short summary, including the HTTP status and Cloudflare ray ID when available.
The log contains the steps and versions in use. Add `--debug` or set
`ROOTS_DEBUG=1` to see every step while it runs.

Homebrew installs Node.js and cloudflared with it. The starter is one file,
`starter/roots.mjs`. It contains three addresses on each of two hosts and no data.

Use `roots starter` to identify the installation and its cache folder.
`roots upgrade --check` compares the protected CLI with the server without installing.
`roots upgrade` installs the advertised version, including an intentional rollback.
If an old cache has a checksum without a version, a different file also requires
this explicit upgrade. The check reports the installed version as unknown.
`brew upgrade rootsenergy/tap/roots` upgrades this starter separately.

If two downloads finish together, one may report `UPDATE_CONFLICT`. Retry after
the other command finishes. If an interrupted update left a `.update` file in
the cache, its contents name the process ID. Only remove that file once you
have confirmed that the process has stopped and no update is running.

If the starter reports a cache read error, check the permissions on both
cache files first. An unreadable file or invalid receipt stops the installation.
For a corrupt receipt, clear the two cache files as described below, then use
`roots start` to fetch and verify a fresh copy.

Run `roots agents remove` to remove its skills before uninstalling the starter
with `brew uninstall rootsenergy/tap/roots`. To clear the CLI cache,
remove only `roots-estimate.mjs` and `roots-estimate.checked` from the folder reported
by `roots starter`. This does not sign you out. Cloudflare Access manages your
browser and cloudflared sessions. Ask the administrator to revoke access if needed.
