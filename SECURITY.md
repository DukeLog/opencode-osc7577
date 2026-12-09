# Security policy

## Supported versions

Only the latest [release](https://github.com/DukeLog/opencode-osc7577/releases) gets fixes: what
`@dukelog/opencode-osc7577@latest` installs. Check that the problem is still there in it, if you can.

## Reporting a vulnerability

Do not open a public issue. Report it privately: **Security** tab → **Report a vulnerability**
([direct link](https://github.com/DukeLog/opencode-osc7577/security/advisories/new)). If that button
is missing, open an issue that only asks for a private contact, with no details.

Say what an attacker can do and how: the plugin, OpenCode and terminal versions, the OS, and the steps
that show it.

You will get an acknowledgement, and a confirmed problem is fixed in a new release with an advisory
that credits you, unless you would rather not be named. The project is kept in spare time, so no
response time is promised, but security reports come first.

## Scope

The plugin runs inside the OpenCode TUI, with its permissions. It:

- reads the terminal's token, `OSC7577_TOKEN`, from the TUI's own initial environment
  (`/proc/<pid>/environ` on Linux, `ps eww` on macOS), and removes it from the TUI's environment where
  it is still set;
- writes OSC 7577 reports to the TUI's own terminal (`/dev/tty`): a command, a directory, the TUI's pid,
  the time, and a hash of them with the token;
- reads which session the TUI shows, and that session's directory;
- makes no network calls and writes no files.

In scope is anything that breaks these bounds, for example: the token reaching anything but the hash (a
report, a log, an error message, a child process); a report that reopens a session other than the one on
screen, or a command or directory that did not come from OpenCode's own data; a report sent where the
terminal gave no token; input from a session (its title, messages, files) changing the command that is
reported.

Out of scope: OpenCode itself; the terminal's handling of reports and its resume rules; anyone who can
already run commands as you, read your processes' environments, or edit your `cli.json`. The
[protocol's threat model](https://www.superlogical.com/rex/docs/build/program-resume#threat-model)
treats programs running as the same user as trusted, and so does this plugin.
