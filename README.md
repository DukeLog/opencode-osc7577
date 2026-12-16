# opencode-osc7577

[![CI](https://github.com/DukeLog/opencode-osc7577/actions/workflows/ci.yml/badge.svg)](https://github.com/DukeLog/opencode-osc7577/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/DukeLog/opencode-osc7577)](https://github.com/DukeLog/opencode-osc7577/releases)
[![npm](https://img.shields.io/npm/v/@dukelog/opencode-osc7577)](https://www.npmjs.com/package/@dukelog/opencode-osc7577)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Brings your [OpenCode](https://opencode.ai) sessions back when the terminal restarts.**

When the [Rex](https://www.superlogical.com/rex) server restarts (an update, a crash, a reboot), it
restores every session, tab and pane, and restarts the programs in them that said how to bring them
back. OpenCode does not say: Rex ships a rule for it, but OpenCode sends no report, so every pane where
it ran comes back as an empty shell, and you go looking for your sessions again.

This plugin makes OpenCode send that report. It tells the terminal, over the
[Program Resume Protocol](https://www.superlogical.com/rex/docs/build/program-resume) (OSC 7577), the
command that reopens the session on screen: `opencode --session <id>`, in the session's directory. After
a restart each pane comes back in the session it showed.

## What it reports

| On screen | The terminal is told |
|---|---|
| a session, or one of its subagents | `opencode --session <the root session>`, in the session's directory |
| the home screen | there is nothing to bring back (`clear`) |
| OpenCode's session tabs (one TUI, several sessions) | there is nothing to bring back: no one command reopens them all |

A new report goes out each time this changes: you open another session, start a new one, go home. It goes
out again when OpenCode gets the terminal back after Ctrl+Z and `fg`, because whatever ran meanwhile may
have replaced the record.

A TUI started with `--server <url>` reports `opencode --server <url> --session <id>`, so that it would come
back to that server and not to the local one, in the directory the TUI runs in (the session's directory is
on the server's machine). Rex does not trust that command by default; see [Rex rules](#rex-rules).

## Requirements

- **OpenCode 2.2.0 or newer.** Checked on 2.2.0, 2.2.7, 2.3.0, 2.3.2, 2.4.0, 2.4.6, 2.5.0 and 2.5.1, with Rex.
- **A terminal that supports OSC 7577.** That is Rex; the protocol is open, so any terminal that adopts it
  works the same way. Elsewhere the plugin finds no token and writes nothing.
- **macOS or Linux.** Not Windows.

## Install

```sh
opencode plugin add @dukelog/opencode-osc7577@latest
```

OpenCode recognises a TUI plugin and adds it to `~/.config/opencode/cli.json`. Running TUIs load it by
themselves, and each reports the session it shows within seconds. Nothing needs to be configured:
Rex's built-in `opencode` rule already trusts the command. New versions come with
`opencode plugin update` ([Updating](#updating)).

Instead of the command, the entry can be written into `cli.json` by hand, for example from dotfiles; a TUI
that starts with it installs the plugin from npm:

```jsonc
{
  "$schema": "https://opencode.ai/v2/cli.json",
  "plugins": ["@dukelog/opencode-osc7577@latest"]
}
```

To see what a pane would come back as, run this inside it, or with `-b <block>` from another pane:

```sh
rex block call -b "$REX_BLOCK" program_resume_records
```

```json
{"records":[{"owner":{"pid":48211,"name":"opencode"},"program":"opencode","cwd":"/Users/you/code/app","reported_at":"2026-12-09T14:37:45Z","chosen":true,"trusted":true,"rule":"opencode","command":["opencode","--session","ses_da4f8b1c2ffeWq0e3kHn7sYt2Q"]}]}
```

An empty list means the pane shows no single session (home, tabs) or the plugin is not loaded there.

## Rex rules

Rex resumes only what a [resume rule](https://www.superlogical.com/rex/docs/customize/resume-rules) trusts.
The built-in `opencode` rule trusts `opencode --session <id>` and nothing after it. Some changes you may
want, in `init.lua`:

```lua
-- Resume OpenCode only in projects under ~/code
rex.set("resume.trust.opencode.dir", "~/code")

-- Never resume OpenCode
rex.set("resume.trust.opencode", false)

-- Also resume TUIs that talk to the server on devbox
rex.set("resume.trust.opencode-devbox", {
  command = { "opencode", "--server", "http://devbox:4096", "--session", rex.match.id },
})
```

A resumed program starts with the environment of a new terminal, not the one it had. A server that needs
`OPENCODE_PASSWORD` gets it only if your shell's startup files set it.

`rex config check` lists the rules in force.

## How it works

- **The token.** Rex gives each pane a secret, `OSC7577_TOKEN`, and accepts a report only if it carries a
  hash of the report and that token. OpenCode deletes the variable from its environment when it starts,
  so that the programs it runs cannot report in its place. The plugin reads it from the process's initial
  environment instead: `/proc/<pid>/environ` on Linux; on macOS, what `ps eww` shows after the command
  line. Where the variable is still set, the plugin takes it and removes it.
- **The report** is one write of one escape sequence to the TUI's own terminal, `/dev/tty`. It carries
  the command, the directory, the TUI's pid, the time and the hash, never the token.
- **The session.** The plugin follows what OpenCode shows (its route and session data, reactively) and
  reports the root session: a subagent's session is reopened from its parent.
- **Quitting.** Nothing is sent when OpenCode exits. Rex drops the record of a program you quit about
  two seconds after it exits; a TUI ended by the terminal itself (SIGHUP, SIGTERM), which is what a
  restart does, must keep its record.

## Safe by default

- **Nothing without a token.** No token, no write: in a terminal without OSC 7577, over `ssh`, in a
  multiplexer that does not pass it on, the plugin does nothing.
- **The token stays put.** It is used only to compute the hash. It is not written, logged, stored or
  passed on.
- **The terminal decides.** A report is a hint: Rex checks it against its rules and resumes only what
  they trust, as the commands they allow.
- **No network, no files.** The plugin runs in the TUI and talks to nothing but its terminal. It has no
  runtime dependencies.

## Limits

- **Flags do not come back.** Launch flags such as `--auto`, `--prompt`, `--continue` and `--standalone`
  are not replayed. Permissions in the resumed TUI follow its settings and the permissions you saved, so
  dropping `--auto` does not by itself bring the prompts back; without `--standalone` the session comes
  back through the background service, which has the same sessions. Only `--server` is kept.
- **The directory must still exist.** Rex does not resume a record whose directory is gone; the pane
  comes back as a shell.
- **A shell above OpenCode is not restored.** Rex restarts the reported command, not a `nix develop`,
  `direnv` shell or `sudo` it ran under.
- **`opencode mini`** does not load TUI plugins, so it is not reported.
- **Terminals that cannot see a process exit** keep the last record after you quit OpenCode, and may
  reopen that session at their next restart. Rex is not one of them.

## Updating

```sh
opencode plugin check                                    # lists the plugins that have a newer version
opencode plugin update @dukelog/opencode-osc7577@latest  # or `opencode plugin update` for all of them
```

`plugin update` and `plugin remove` take the entry exactly as it is in `cli.json`, `@latest` included;
without it OpenCode answers that the plugin is not configured.

A TUI started after the update loads the new version; one that is already running keeps the version it
loaded until it is restarted (OpenCode 2.5.0).

OpenCode's documentation says that an entry with `@latest` also updates by itself, when OpenCode starts and
every 24 hours. For a TUI plugin, which lives in `cli.json`, OpenCode 2.5.0 did not do so when a TUI
started (watched for 5 minutes), so update by hand when a
[release](https://github.com/DukeLog/opencode-osc7577/releases) comes out. Every version on npm is a
release of this repository. An exact version (`@dukelog/opencode-osc7577@0.1.1`) is pinned and skipped by
`plugin update`.

## Removing

```sh
opencode plugin remove @dukelog/opencode-osc7577@latest
```

This takes the entry out of `cli.json`. The records already sent stay with Rex until each TUI exits.

## Development

```sh
npm ci          # dev tools only: the plugin has no runtime dependencies
npm run check   # lint, formatting, types, unused code
npm test        # the whole suite
```

What CI checks and how a release is made: [CONTRIBUTING.md](CONTRIBUTING.md).

| file | what is in it |
|---|---|
| `src/resume.js` | the record for what is on screen, the OSC 7577 report, sending it when it changes |
| `src/token.js` | finding the terminal's token in the process's initial environment |
| `src/plugin.js` | the plugin at work in one TUI: the session on screen, the terminal, Ctrl+Z and `fg` |
| `src/tui.js` | the plugin entry |

## License

MIT
