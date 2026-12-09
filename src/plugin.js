// @ts-check
// The plugin at work in one TUI: follows the session on screen and keeps the terminal's record in step.
// Everything it touches outside OpenCode's context comes in through `deps`, so the tests can drive it.

import * as fs from "node:fs";
import { createResume, desiredRecord, serverFrom } from "./resume.js";
import { readToken } from "./token.js";

/**
 * The parts of OpenCode's TUI plugin context that the plugin reads. What they return comes from
 * OpenCode and is checked where it is read.
 * @typedef {object} PluginContext
 * @property {{ router: { current(): unknown }, tabs?: { enabled?(): unknown } }} ui
 * @property {{ session: { root(sessionID: string): unknown, get(sessionID: string): unknown } }} data
 */

/**
 * @typedef {object} Deps
 * @property {<T>(fn: (dispose: () => void) => T) => T} createRoot Solid's, from the TUI
 * @property {(fn: () => void) => void} createEffect Solid's, from the TUI
 * @property {number} [pid]
 * @property {readonly string[]} [args] the TUI's arguments, without the program
 * @property {() => Promise<string | undefined>} [token]
 * @property {{ write(text: string): void, close(): void }} [terminal]
 * @property {{ on(signal: "SIGCONT", listener: () => void): unknown, off(signal: "SIGCONT", listener: () => void): unknown }} [signals]
 */

/**
 * The controlling terminal, written to directly: the renderer has no raw output of its own. A report goes
 * out whole: a short write is followed by the rest, since half an escape sequence would swallow what the
 * renderer writes next.
 * @param {string} [path]
 * @param {Pick<typeof fs, "openSync" | "writeSync" | "closeSync">} [io]
 */
export function ttyWriter(path = "/dev/tty", io = fs) {
  /** @type {number | undefined} */
  let fd;
  const close = () => {
    if (fd === undefined) return;
    try {
      io.closeSync(fd);
    } catch {
      // Already gone.
    }
    fd = undefined;
  };
  return {
    /** @param {string} text */
    write(text) {
      fd ??= io.openSync(path, "w");
      try {
        const bytes = Buffer.from(text);
        for (let done = 0; done < bytes.length;) {
          const written = io.writeSync(fd, bytes, done);
          if (!(written > 0)) throw new Error("the terminal took no bytes");
          done += written;
        }
      } catch (error) {
        // Reopen next time: the terminal may have been replaced.
        close();
        throw error;
      }
    },
    close,
  };
}

/** @param {unknown} value */
const isObject = (value) => typeof value === "object" && value !== null;

/**
 * The root session on screen and its directory, as far as OpenCode knows them now.
 * @param {PluginContext} context
 * @returns {{ root?: string, directory?: string, tabs: boolean }}
 */
export function onScreen(context) {
  const tabs = context.ui.tabs?.enabled?.() === true;
  const route = context.ui.router.current();
  if (!isObject(route) || !("type" in route) || route.type !== "session") return { tabs };
  const sessionID = "sessionID" in route ? route.sessionID : undefined;
  if (typeof sessionID !== "string" || sessionID === "" || sessionID === "dummy") return { tabs };
  const root = context.data.session.root(sessionID);
  if (typeof root !== "string" || root === "") return { tabs };
  const session = context.data.session.get(root);
  const location = isObject(session) && "location" in session ? session.location : undefined;
  const directory = isObject(location) && "directory" in location ? location.directory : undefined;
  return typeof directory === "string" && directory !== "" ? { root, directory, tabs } : { root, tabs };
}

/**
 * Starts reporting for this TUI. Returns the cleanup for the plugin's `setup`.
 * @param {PluginContext} context
 * @param {Deps} deps
 * @returns {() => void}
 */
export function start(context, deps) {
  const pid = deps.pid ?? process.pid;
  const server = serverFrom(deps.args ?? process.argv.slice(2));
  const terminal = deps.terminal ?? ttyWriter();
  const signals = deps.signals ?? process;
  const resume = createResume({ pid, token: deps.token ?? (() => readToken({ pid })), write: terminal.write });

  const dispose = deps.createRoot((dispose) => {
    deps.createEffect(() => resume.want(desiredRecord({ ...onScreen(context), server })));
    return dispose;
  });
  // Back from a stop (Ctrl+Z, then fg): whatever ran in between may have taken the terminal's record.
  const onContinue = () => resume.refresh();
  signals.on("SIGCONT", onContinue);

  return () => {
    signals.off("SIGCONT", onContinue);
    dispose();
    resume.close();
    terminal.close();
  };
}
