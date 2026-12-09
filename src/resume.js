// @ts-check
// Program Resume reports (OSC 7577): what the pane should come back as, and the escape sequence that tells
// the terminal so. Pure: the token, the terminal and the clock are passed in.
// Spec: https://www.superlogical.com/rex/docs/build/program-resume

import { createHash } from "node:crypto";

/**
 * What the terminal is told: a command that brings the pane back, or that there is none.
 * @typedef {{ argv: string[], cwd?: string } | { clear: true }} ResumeRecord
 */

/** The total length every terminal must accept. A longer report may be ignored and leave the old record. */
const MAX_REPORT = 2048;

/** A session ID Rex's built-in `opencode` rule accepts (`rex.match.id`). */
const SESSION_ID = /^\w{1,128}$/;

/** Flags of the TUI that take a value, so that their value is not read as a flag. */
const VALUE_FLAGS = new Set(["--session", "-s", "--prompt", "-p", "--server", "--log-level", "--completions"]);

/** @param {string} text */
const hasControl = (text) =>
  [...text].some((char) => {
    const code = /** @type {number} */ (char.codePointAt(0));
    return code <= 0x1f || (code >= 0x7f && code <= 0x9f);
  });

/** @param {string} text */
const base64 = (text) => Buffer.from(text, "utf8").toString("base64");

/**
 * The OSC 7577 sequence for a record, or undefined when the protocol does not allow it.
 * @param {{ pid: number, time: number, record: ResumeRecord, token: string }} report
 * @returns {string | undefined}
 */
export function encodeReport({ pid, time, record, token }) {
  if (!token || !Number.isSafeInteger(pid) || pid <= 0 || !Number.isSafeInteger(time) || time <= 0) return undefined;
  let body = `pid=${pid}:time=${time}`;
  if ("clear" in record) {
    body += ":clear=1";
  } else {
    const { argv, cwd } = record;
    if (argv.length === 0 || argv.some(hasControl)) return undefined;
    // The program: a bare name that is not a flag, or an absolute path.
    if (argv[0] === "" || argv[0].startsWith("-") || (argv[0].includes("/") && !argv[0].startsWith("/"))) {
      return undefined;
    }
    body += `:argv=${argv.map(base64).join(",")}`;
    if (cwd !== undefined) {
      if (!cwd.startsWith("/") || hasControl(cwd)) return undefined;
      body += `:cwd=${base64(cwd)}`;
    }
  }
  const mac = createHash("sha256").update(`${body}:${token}`).digest("hex");
  const report = `\x1b]7577;${body}:mac=${mac}\x1b\\`;
  return Buffer.byteLength(report) <= MAX_REPORT ? report : undefined;
}

/**
 * The server the TUI was started against (`--server <url>`), or undefined for the background service.
 * @param {readonly string[]} args the TUI's arguments, without the program
 * @returns {string | undefined}
 */
export function serverFrom(args) {
  let server;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") break;
    if (arg.startsWith("--server=")) server = arg.slice("--server=".length);
    else if (VALUE_FLAGS.has(arg)) {
      if (arg === "--server") server = args[i + 1];
      i++;
    }
  }
  return server || undefined;
}

/**
 * What the pane should come back as. A session on screen: `opencode --session <root>` in the session's
 * directory. A TUI that talks to a server other than the background service keeps `--server <url>`, so
 * that it comes back to the same one, and sends no directory: the session's is on the server's machine,
 * so the terminal uses the TUI's own. The home screen, OpenCode's tabs (one TUI, several sessions) and an
 * ID the terminal's rule cannot match have no one command: clear.
 * @param {{ root?: string, directory?: string, tabs?: boolean, server?: string }} screen
 * @returns {ResumeRecord}
 */
export function desiredRecord({ root, directory, tabs, server }) {
  if (tabs || !root || !SESSION_ID.test(root)) return { clear: true };
  if (server) return { argv: ["opencode", "--server", server, "--session", root] };
  const argv = ["opencode", "--session", root];
  return directory ? { argv, cwd: directory } : { argv };
}

/**
 * Sends the wanted record whenever it changes. Until the token is known the record waits; without a
 * token (the terminal does not support OSC 7577) nothing is ever written. Nothing is cleared on close:
 * a TUI ended by SIGHUP or SIGTERM, as when the terminal restarts, must stay resumable.
 * @param {{
 *   pid: number,
 *   token: () => Promise<string | undefined> | string | undefined,
 *   write: (report: string) => void,
 *   now?: () => number,
 * }} options
 */
export function createResume({ pid, token, write, now = Date.now }) {
  /** @type {string | undefined} */
  let known;
  /** @type {ResumeRecord | undefined} */
  let wanted;
  /** @type {string | undefined} */
  let sentKey;
  let lastTime = 0;
  let closed = false;

  /** @param {boolean} again send even when the terminal already has this record */
  const flush = (again) => {
    if (closed || !known || !wanted) return;
    const key = JSON.stringify(wanted);
    if (key === sentKey && !again) return;
    // A terminal ignores a report older than the last one it accepted from this process.
    lastTime = Math.max(lastTime, Math.floor(now() / 1000));
    let report = encodeReport({ pid, time: lastTime, record: wanted, token: known });
    // A command that cannot be reported must not leave the earlier one to be resumed in its place.
    if (!report && !("clear" in wanted)) {
      report = encodeReport({ pid, time: lastTime, record: { clear: true }, token: known });
    }
    if (!report) return;
    try {
      write(report);
      sentKey = key;
    } catch {
      // The terminal is gone or not writable now; the next change tries again.
    }
  };

  Promise.resolve()
    .then(token)
    .then(
      (value) => {
        known = value || undefined;
        flush(false);
      },
      () => {},
    );

  return {
    /** @param {ResumeRecord} record */
    want(record) {
      wanted = record;
      flush(false);
    },
    /** Sends the record again, as after the TUI got its terminal back from another program. */
    refresh() {
      flush(true);
    },
    close() {
      closed = true;
    },
  };
}
