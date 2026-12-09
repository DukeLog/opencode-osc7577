import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { readToken, tokenFromEnviron, tokenFromPs } from "../src/token.js";

const A = "a".repeat(22);
const B = "B_-9".repeat(16);

test("the token in an environment block", () => {
  assert.equal(tokenFromEnviron(`HOME=/u\0OSC7577_TOKEN=${A}\0TERM=x\0`), A);
  assert.equal(tokenFromEnviron(`OSC7577_TOKEN=${B}`), B);
  assert.equal(tokenFromEnviron(`OSC7577_TOKEN=${A}\0OSC7577_TOKEN=${B}\0`), A, "the first one, as getenv");
  assert.equal(tokenFromEnviron("HOME=/u\0"), undefined);
  assert.equal(tokenFromEnviron("OSC7577_TOKEN=short\0"), undefined);
  assert.equal(tokenFromEnviron(`OSC7577_TOKEN=${A}!\0`), undefined);
  assert.equal(tokenFromEnviron(`XOSC7577_TOKEN=${A}\0`), undefined);
  assert.equal(tokenFromEnviron(""), undefined);
});

test("the token in ps output: only in what the environment adds to the command line", () => {
  const command = "/opt/homebrew/bin/opencode --session ses_1\n";
  const ps = (env) => ({ command, withEnvironment: `/opt/homebrew/bin/opencode --session ses_1 ${env}\n` });
  assert.equal(tokenFromPs(ps(`TERM=xterm-rex OSC7577_TOKEN=${A} HOME=/Users/u`)), A);
  assert.equal(tokenFromPs(ps(`OSC7577_TOKEN=${B}`)), B);
  assert.equal(tokenFromPs(ps(`OSC7577_TOKEN=${A} OSC7577_TOKEN=${B}`)), A, "the first one, as getenv");
  assert.equal(tokenFromPs(ps("OSC7577_TOKEN=short")), undefined);
  assert.equal(tokenFromPs(ps(`XOSC7577_TOKEN=${A}`)), undefined);
  assert.equal(tokenFromPs(ps(`FOO=bar_OSC7577_TOKEN=${A}`)), undefined, "inside another variable's value");
  assert.equal(tokenFromPs(ps(`OSC7577_TOKEN=${"a".repeat(65)}`)), undefined);
  assert.equal(tokenFromPs(ps("HOME=/Users/u")), undefined);
});

test("an argument that looks like the variable is never taken for it", () => {
  const command = `opencode --prompt OSC7577_TOKEN=${A} PATH=/bin`;
  assert.equal(tokenFromPs({ command, withEnvironment: `${command} HOME=/u` }), undefined);
  assert.equal(tokenFromPs({ command, withEnvironment: `${command} OSC7577_TOKEN=${B}` }), B);
});

test("ps outputs that do not line up give no token", () => {
  const env = `OSC7577_TOKEN=${A}`;
  assert.equal(tokenFromPs({ command: "opencode -s x", withEnvironment: `opencode -s y ${env}` }), undefined);
  assert.equal(tokenFromPs({ command: "", withEnvironment: env }), undefined);
  assert.equal(tokenFromPs({ command: "opencode", withEnvironment: `opencode${env}` }), undefined);
});

test("a token still in the environment is taken from there and kept from the programs OpenCode starts", async () => {
  const env = { OSC7577_TOKEN: A, HOME: "/u" };
  const fail = () => assert.fail("not looked up elsewhere");
  assert.equal(await readToken({ pid: 1, env, platform: "linux", environ: fail, ps: fail }), A);
  assert.deepEqual(env, { HOME: "/u" });
  const bad = { OSC7577_TOKEN: "short" };
  assert.equal(await readToken({ pid: 1, env: bad, platform: "darwin", ps: fail }), undefined);
  assert.deepEqual(bad, {});
});

test("Linux reads /proc/<pid>/environ, and ps when that cannot be read", async () => {
  const seen = [];
  const environ = async (pid) => (seen.push(`environ ${pid}`), `OSC7577_TOKEN=${A}\0`);
  const ps = async (pid) => (
    seen.push(`ps ${pid}`),
    { command: "opencode", withEnvironment: `opencode OSC7577_TOKEN=${B}` }
  );
  assert.equal(await readToken({ pid: 7, env: {}, platform: "linux", environ, ps }), A);
  const missing = async () => {
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  };
  assert.equal(await readToken({ pid: 8, env: {}, platform: "linux", environ: missing, ps }), B);
  assert.deepEqual(seen, ["environ 7", "ps 8"]);
});

test("macOS reads ps; a failing ps and Windows give no token", async () => {
  const ps = async () => ({ command: "opencode", withEnvironment: `opencode OSC7577_TOKEN=${B}` });
  const environ = () => assert.fail("no /proc outside Linux");
  assert.equal(await readToken({ pid: 7, env: {}, platform: "darwin", environ, ps }), B);
  const broken = async () => {
    throw new Error("ps: timeout");
  };
  assert.equal(await readToken({ pid: 7, env: {}, platform: "darwin", ps: broken }), undefined);
  assert.equal(await readToken({ pid: 7, env: {}, platform: "win32", ps }), undefined);
});

// The real lookups: a process that deletes the variable, as OpenCode does, still has it in its initial
// environment. Both ways are tried on every system: as Linux (/proc, and ps where there is no /proc)
// and as macOS (ps).
for (const platform of ["linux", "darwin"]) {
  test(
    `a process that deleted the token from its environment still gives it up (looked up as on ${platform})`,
    { skip: process.platform === "win32" && "no /proc and no ps eww on Windows", timeout: 20_000 },
    async () => {
      const token = randomBytes(24).toString("base64url");
      const child = spawn(
        process.execPath,
        [
          "-e",
          'delete process.env.OSC7577_TOKEN; console.log("ready"); setInterval(() => {}, 1000)',
          `OSC7577_TOKEN=${"f".repeat(32)}`,
        ],
        { env: { PATH: process.env.PATH, OSC7577_TOKEN: token }, stdio: ["ignore", "pipe", "inherit"] },
      );
      try {
        await once(child.stdout, "data");
        assert.equal(await readToken({ pid: child.pid, env: {}, platform }), token);
      } finally {
        child.kill("SIGKILL");
      }
    },
  );
}

test(
  "a process without the token gives none, even with an argument that looks like it",
  { skip: process.platform === "win32" && "no /proc and no ps eww on Windows", timeout: 20_000 },
  async () => {
    const fake = `OSC7577_TOKEN=${"f".repeat(32)}`;
    const child = spawn(process.execPath, ["-e", 'console.log("ready"); setInterval(() => {}, 1000)', fake], {
      env: { PATH: process.env.PATH },
      stdio: ["ignore", "pipe", "inherit"],
    });
    try {
      await once(child.stdout, "data");
      for (const platform of ["linux", "darwin"]) {
        assert.equal(await readToken({ pid: child.pid, env: {}, platform }), undefined, platform);
      }
    } finally {
      child.kill("SIGKILL");
    }
  },
);
