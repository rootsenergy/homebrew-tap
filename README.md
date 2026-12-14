# Roots CLI starter

`roots` signs you in with your Roots account and loads the Roots CLI for you.
The CLI itself is not in this repository. It is served only to signed-in
people with the matching access, and the starter checks the file it loads
against the server's checksum before it runs it.

```sh
brew install rootsenergy/tap/roots && roots start --staging
```

`roots start` opens the browser if sign-in is needed. It shows the account, the environment and up to five recent cases. If you already have a case link, `roots start --sign-in-only` checks your account without listing other cases. Afterwards `roots <command>`
runs the CLI and keeps it current. Without a Roots account the starter does
nothing. Ask the Roots administrator for access.

Production is the default. Add `--staging` to any call to use Staging for that
call only, or set `ROOTS_ESTIMATE_TARGET=staging` for one terminal session.
Nothing is remembered between calls. Production is not yet open for the CLI;
until then the starter answers `TARGET_CLOSED` and names the Staging call.

If something fails, the starter prints a diagnosis below its answer: each step,
the HTTP status and Cloudflare ray ID of each request, and the versions in use.
It never contains a token or a cookie. The same text is kept in
`roots-starter-last-run.log` in the temporary folder; `roots starter` names it.
Add `--debug` (or set `ROOTS_DEBUG=1`) to see every step while it runs.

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

Remove the starter with `brew uninstall rootsenergy/tap/roots`. To clear the CLI cache,
remove only `roots-estimate.mjs` and `roots-estimate.checked` from the folder reported
by `roots starter`. This does not sign you out. Cloudflare Access manages your
browser and cloudflared sessions. Ask the administrator to revoke access if needed.
