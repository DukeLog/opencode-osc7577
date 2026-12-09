// @ts-check
// The terminal's token (OSC7577_TOKEN). OpenCode deletes it from its environment at startup, so the
// plugin finds it where the process's initial environment is kept: /proc/<pid>/environ on Linux,
// `ps eww` on macOS and the BSDs. The token is only ever used to compute a report's mac: it is not
// written, logged or passed on.

import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";

const NAME = "OSC7577_TOKEN";
/** 22 to 64 characters of [A-Za-z0-9_-], as the protocol requires. */
const VALID = /^[\w-]{22,64}$/;
/** The variable in the environment part of `ps eww` output, where entries are separated by spaces. */
const IN_PS = /(?:^|\s)OSC7577_TOKEN=([\w-]{22,64})(?=\s|$)/;

/**
 * The token of a NUL-separated environment block, such as /proc/<pid>/environ.
 * @param {string} block
 * @returns {string | undefined}
 */
export function tokenFromEnviron(block) {
  const entry = block.split("\0").find((line) => line.startsWith(`${NAME}=`));
  const value = entry?.slice(NAME.length + 1);
  return value !== undefined && VALID.test(value) ? value : undefined;
}

/**
 * The token from two `ps` outputs for one process: `ps -ww -o command=`, the command line, and
 * `ps eww -o command=`, the same line followed by the environment. Only what the second adds is searched,
 * so an argument that looks like the variable is never taken for it. Outputs that do not line up give
 * no token. ps shows no boundary inside the environment: a value that itself contains
 * ` OSC7577_TOKEN=…` would be read as the variable. Only a program of the same user can set one, which
 * the protocol trusts, and a wrong token makes the terminal ignore the report.
 * @param {{ command: string, withEnvironment: string }} output
 * @returns {string | undefined}
 */
export function tokenFromPs({ command, withEnvironment }) {
  const line = command.replace(/\n$/, "");
  const full = withEnvironment.replace(/\n$/, "");
  if (line === "" || !full.startsWith(`${line} `)) return undefined;
  return IN_PS.exec(full.slice(line.length))?.[1];
}

/** @param {number} pid */
const readEnviron = (pid) => readFile(`/proc/${pid}/environ`, "latin1");

/**
 * @param {string[]} args
 * @returns {Promise<string>}
 */
const runPs = (args) =>
  new Promise((resolve, reject) => {
    execFile(
      "/bin/ps",
      args,
      { timeout: 5000, maxBuffer: 4 << 20, env: { ...process.env, LC_ALL: "C" } },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });

/** @param {number} pid */
const psOutputs = async (pid) => ({
  command: await runPs(["-ww", "-o", "command=", "-p", String(pid)]),
  withEnvironment: await runPs(["eww", "-o", "command=", "-p", String(pid)]),
});

/**
 * The token handed to this process by the terminal, or undefined when there is none.
 * @param {{
 *   pid: number,
 *   env?: Record<string, string | undefined>,
 *   platform?: string,
 *   environ?: (pid: number) => Promise<string>,
 *   ps?: (pid: number) => Promise<{ command: string, withEnvironment: string }>,
 * }} options
 * @returns {Promise<string | undefined>}
 */
export async function readToken({ pid, env = process.env, platform = process.platform, environ, ps }) {
  // An OpenCode that leaves the variable in place: read it, and keep it from the programs it starts.
  const direct = env[NAME];
  if (direct !== undefined) {
    delete env[NAME];
    return VALID.test(direct) ? direct : undefined;
  }
  if (platform === "win32") return undefined;
  if (platform === "linux") {
    try {
      return tokenFromEnviron(await (environ ?? readEnviron)(pid));
    } catch {
      // No /proc: fall back to ps.
    }
  }
  try {
    return tokenFromPs(await (ps ?? psOutputs)(pid));
  } catch {
    return undefined;
  }
}
