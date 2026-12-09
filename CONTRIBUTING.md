# Contributing

The plugin has no runtime dependencies. The tools below are dev dependencies only, pinned by
`package-lock.json`.

## Issues

Bugs and feature requests go through the [issue forms](https://github.com/DukeLog/opencode-osc7577/issues/new/choose).
A security problem is reported privately, as [SECURITY.md](SECURITY.md) says, never in a public issue.
Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## Setup

The tests run on Node 20 or newer. For development Node 24 is simplest, as in CI: the dev tools need
Node 20.19, 22.13 or newer, and coverage needs 22.8 or newer. The plugin itself runs inside OpenCode.

```sh
npm ci
```

## Commands

| command | what it does |
|---|---|
| `npm run check` | everything CI checks besides the tests: `lint`, `format:check`, `typecheck`, `knip` |
| `npm run lint` | ESLint, correctness rules only, regular expressions included (`eslint-plugin-regexp`); any warning fails |
| `npm run format` | formats the code with Prettier (`format:check` only checks) |
| `npm run typecheck` | `tsc --noEmit` over `src/`, see below |
| `npm run knip` | Knip: exports, files and dependencies that nothing uses |
| `npm test` | the whole suite |
| `npm run test:coverage` | the whole suite with coverage of `src/`; fails below the thresholds in `package.json` |

Before a pull request: `npm run check` and `npm test`.

## Code layout

| file | what is in it | imports |
|---|---|---|
| `src/resume.js` | the record for what is on screen, the OSC 7577 report and its mac, sending a record when it changes | |
| `src/token.js` | the terminal's token from the process's initial environment: `/proc/<pid>/environ`, `ps eww` | |
| `src/plugin.js` | the plugin at work in one TUI: what is on screen, the terminal, SIGCONT | resume, token |
| `src/tui.js` | the plugin entry: Solid's `createRoot` and `createEffect` from the TUI | plugin |

`resume.js` is pure: no I/O and no clocks. `plugin.js` takes everything it touches outside OpenCode's
context (Solid, the token, the terminal, signals) as arguments, so the tests drive it with fakes. The
tests of a module are in the file of the same name in `test/`.

`solid-js` is imported but not installed with the plugin: OpenCode resolves it to its own copy at
runtime, which is what makes the plugin's effect follow OpenCode's state. It is an optional peer
dependency for that reason, and a dev dependency for the types and the tests.

## The tests with real processes

`test/token.test.js` starts a Node process with a token in its environment that deletes it at once, as
OpenCode does, and reads it back the two ways the plugin does: through `/proc/<pid>/environ` (Linux) and
through `ps eww` (macOS, and Linux where `/proc` cannot be read). Both ways are tried on every system,
so they need `/bin/ps`; they are skipped on Windows. Every process they start is killed when the test
ends.

Nothing in the suite writes to your terminal: the plugin entry is started and stopped before it could
know a token.

## Checking in a real terminal

The suite has no terminal and no OpenCode. A change to what the plugin reads from OpenCode, or to what it
sends, also needs a run in OpenCode inside Rex:

1. Point a local checkout at OpenCode: in `~/.config/opencode/cli.json`, replace the npm entry with the
   absolute path of the checkout (a directory with `package.json` loads through its `exports`).
2. Open a session in a Rex pane and check the record:
   `rex block call -b "$REX_BLOCK" program_resume_records`.
3. Restart the Rex server (`rex server restart`, or quit and reopen the Mac app) and check that the pane
   comes back in its session.

Say in the pull request which OpenCode and Rex versions you used and what you saw.

## Type checks

`npm run typecheck` checks every file of `src/` (`checkJs` in `tsconfig.json`), and every one of them also
opens with `// @ts-check`, so that an editor checks it too. The test files are not type-checked.

The types are JSDoc. What comes from OpenCode (the route, sessions) is `unknown`, or an object whose fields
are, and is checked where it is read (`onScreen` in `plugin.js`). There is no `@ts-ignore`; a cast
(`/** @type {…} */ (x)`) holds for a reason that is next to it.

## CI

`.github/workflows/ci.yml` runs on every pull request and on every push to `main`:

| job | what it runs |
|---|---|
| `quality` | `npm ci`, lint, format check, typecheck, Knip (Node 24) |
| `test (Node 20)`, `test (Node 22)` | `npm test` on Ubuntu |
| `test (Node 24)` | `npm run test:coverage` on Ubuntu; the coverage table is in the job summary |

macOS is not checked on pull requests: its runners can wait in the queue until they are cancelled.
`.github/workflows/macos.yml` runs the suite on macOS every Monday, and by hand. It asks for an Intel
runner (`macos-15-intel`): jobs for the arm64 ones (`macos-latest`) waited for capacity until they were
cancelled. By hand:

```sh
gh workflow run macos.yml --ref main
gh run list --workflow macos.yml --limit 1
```

Dependabot proposes updates of the actions and the dev dependencies once a week.

## Releases

A release is a version in `package.json` and a GitHub release with the tag `v<version>`; npm gets the
same version from CI.

1. A pull request sets the version: `npm version <x.y.z> --no-git-tag-version` changes `package.json`
   and `package-lock.json`. Merge it.
2. Release from `main`: `gh release create v<x.y.z> --target main --title v<x.y.z> --notes-file <notes>`
   (`--prerelease` for a prerelease).
3. `.github/workflows/publish.yml` starts on the published release. It fails unless the tag is
   `v` + the version in `package.json`, runs `npm run check` and `npm test`, and publishes
   `@dukelog/opencode-osc7577` to npm. A prerelease goes to the dist-tag `next`, everything else to
   `latest`, which is what `@dukelog/opencode-osc7577@latest` installs.

Publishing uses npm trusted publishing: npmjs.com accepts this workflow of this repository, by its file
name, and no npm token is stored in GitHub. npm adds a provenance statement (which commit, which
workflow) to every version the workflow publishes. The trusted publisher in the package settings on
npmjs.com is `DukeLog` / `opencode-osc7577` / `publish.yml`, with no environment, allowed to run
`npm publish`. If the workflow file is renamed or moved to another repository, delete it there and
create a new one.

The first version, 0.1.0, is published by hand from `main`, because npm sets a trusted publisher only for
a package that already exists; it has no provenance. Publishing access in the package settings is
"Require two-factor authentication and disallow tokens"; trusted publishing is not affected by it.

A failed publish leaves the GitHub release as it is. When the cause is outside the repository (the
trusted publisher on npmjs.com, the registry), fix it and re-run the failed job: it builds the same tag.
When the cause is in the release itself (the tag and the version differ, a check fails), the fix needs a
new version. A version that is on npm cannot be published again, even after it is unpublished.

## Style

Prettier formats JavaScript, JSON and YAML (`.prettierrc.json`); Markdown is laid out by hand. Comments
in code say what and why, in English, briefly.
