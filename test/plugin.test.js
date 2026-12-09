import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { onScreen, start, ttyWriter } from "../src/plugin.js";
import plugin from "../src/tui.js";

const TOKEN = "t".repeat(32);
const tick = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });
const decode = (report) =>
  /argv=([^:]*)/
    .exec(report)?.[1]
    .split(",")
    .map((part) => Buffer.from(part, "base64").toString());
const cwdOf = (report) => {
  const match = /:cwd=([^:]*)/.exec(report);
  return match ? Buffer.from(match[1], "base64").toString() : undefined;
};

// A stand-in for OpenCode: the route and the sessions it knows, and Solid's effects run again by hand.
function fakeTui({ route = { type: "home" }, sessions = {}, tabs } = {}) {
  const effects = [];
  let disposed = false;
  const solid = {
    createRoot: (fn) => fn(() => (disposed = true)),
    createEffect: (fn) => {
      effects.push(fn);
      fn();
    },
  };
  const state = { route, sessions, tabs };
  const context = {
    ui: {
      router: { current: () => state.route },
      ...(tabs === undefined ? {} : { tabs: { enabled: () => state.tabs } }),
    },
    data: {
      session: {
        root: (id) => state.sessions[id]?.root ?? (state.sessions[id] ? id : undefined),
        get: (id) => state.sessions[id],
      },
    },
  };
  const writes = [];
  const terminal = { write: (text) => writes.push(text), close: () => (terminal.closed = true), closed: false };
  const signals = new EventEmitter();
  const change = (patch) => {
    Object.assign(state, patch);
    for (const fn of effects) fn();
  };
  return { context, solid, writes, terminal, signals, change, isDisposed: () => disposed };
}

const SESSIONS = {
  ses_root: { location: { directory: "/work/app" } },
  ses_child: { root: "ses_root" },
  ses_other: { location: { directory: "/work/other" } },
};

function begin(tui, extra = {}) {
  return start(tui.context, {
    ...tui.solid,
    pid: 4242,
    args: [],
    token: async () => TOKEN,
    terminal: tui.terminal,
    signals: tui.signals,
    ...extra,
  });
}

test("the session on screen is reported as its root, in the root's directory", async () => {
  const tui = fakeTui({ route: { type: "session", sessionID: "ses_child" }, sessions: SESSIONS });
  begin(tui);
  await tick();
  assert.equal(tui.writes.length, 1);
  assert.deepEqual(decode(tui.writes[0]), ["opencode", "--session", "ses_root"]);
  assert.equal(cwdOf(tui.writes[0]), "/work/app");
  assert.ok(tui.writes[0].startsWith("\x1b]7577;pid=4242:time="));
});

test("moving between sessions and home keeps the record in step", async () => {
  const tui = fakeTui({ route: { type: "session", sessionID: "ses_root" }, sessions: SESSIONS });
  begin(tui);
  await tick();
  tui.change({ route: { type: "session", sessionID: "ses_other" } });
  tui.change({ route: { type: "home" } });
  tui.change({ route: { type: "session", sessionID: "ses_child" } });
  assert.deepEqual(
    tui.writes.map((w) => decode(w)?.[2] ?? "clear"),
    ["ses_root", "ses_other", "clear", "ses_root"],
  );
});

test("routes without one session clear the record", async () => {
  for (const route of [
    undefined,
    { type: "plugin", name: "x" },
    { type: "session" },
    { type: "session", sessionID: "" },
    { type: "session", sessionID: "dummy" },
    { type: "session", sessionID: "ses_unknown" },
  ]) {
    const tui = fakeTui({ route, sessions: SESSIONS });
    begin(tui);
    await tick();
    assert.deepEqual(tui.writes.length, 1, JSON.stringify(route));
    assert.match(tui.writes[0], /:clear=1:mac=/, JSON.stringify(route));
  }
});

test("a session whose directory is not known yet is reported without cwd", async () => {
  const tui = fakeTui({ route: { type: "session", sessionID: "ses_x" }, sessions: { ses_x: {} } });
  begin(tui);
  await tick();
  assert.deepEqual(decode(tui.writes[0]), ["opencode", "--session", "ses_x"]);
  assert.equal(cwdOf(tui.writes[0]), undefined);
});

test("with OpenCode's tabs on, one TUI holds several sessions: clear", async () => {
  const tui = fakeTui({ route: { type: "session", sessionID: "ses_root" }, sessions: SESSIONS, tabs: true });
  begin(tui);
  await tick();
  assert.match(tui.writes[0], /:clear=1:mac=/);
  tui.change({ tabs: false });
  assert.deepEqual(decode(tui.writes[1]), ["opencode", "--session", "ses_root"]);
});

test("a TUI started with --server comes back to that server", async () => {
  const tui = fakeTui({ route: { type: "session", sessionID: "ses_root" }, sessions: SESSIONS });
  begin(tui, { args: ["--server", "http://devbox:4096", "-s", "ses_root"] });
  await tick();
  assert.deepEqual(decode(tui.writes[0]), ["opencode", "--server", "http://devbox:4096", "--session", "ses_root"]);
  assert.equal(cwdOf(tui.writes[0]), undefined, "the session's directory is the server's");
});

test("without a token nothing is ever written", async () => {
  const tui = fakeTui({ route: { type: "session", sessionID: "ses_root" }, sessions: SESSIONS });
  begin(tui, { token: async () => undefined });
  await tick();
  tui.change({ route: { type: "home" } });
  tui.signals.emit("SIGCONT");
  assert.equal(tui.writes.length, 0);
});

test("back from a stop, the record is sent again", async () => {
  const tui = fakeTui({ route: { type: "session", sessionID: "ses_root" }, sessions: SESSIONS });
  begin(tui);
  await tick();
  tui.signals.emit("SIGCONT");
  assert.equal(tui.writes.length, 2);
  assert.deepEqual(decode(tui.writes[1]), ["opencode", "--session", "ses_root"]);
});

test("the cleanup stops reporting and lets go of the terminal and the signal", async () => {
  const tui = fakeTui({ route: { type: "session", sessionID: "ses_root" }, sessions: SESSIONS });
  const cleanup = begin(tui);
  await tick();
  assert.equal(tui.signals.listenerCount("SIGCONT"), 1);
  cleanup();
  assert.equal(tui.isDisposed(), true);
  assert.equal(tui.terminal.closed, true);
  assert.equal(tui.signals.listenerCount("SIGCONT"), 0);
  tui.change({ route: { type: "home" } });
  assert.equal(tui.writes.length, 1);
});

test("onScreen reads only what is there", () => {
  const context = (route, session) => ({
    ui: { router: { current: () => route }, tabs: {} },
    data: { session: { root: () => "ses_r", get: () => session } },
  });
  assert.deepEqual(onScreen(context({ type: "session", sessionID: "s" }, null)), { root: "ses_r", tabs: false });
  assert.deepEqual(onScreen(context({ type: "session", sessionID: "s" }, { location: "x" })), {
    root: "ses_r",
    tabs: false,
  });
  assert.deepEqual(onScreen(context({ type: "session", sessionID: "s" }, { location: { directory: 5 } })), {
    root: "ses_r",
    tabs: false,
  });
  assert.deepEqual(onScreen(context("session", {})), { tabs: false });
});

test("ttyWriter writes the reports in order; a terminal that cannot be opened throws to the caller", () => {
  const dir = mkdtempSync(join(tmpdir(), "osc7577-"));
  try {
    const path = join(dir, "tty");
    writeFileSync(path, "");
    const tty = ttyWriter(path);
    tty.write("one");
    tty.write("two");
    tty.close();
    tty.close();
    assert.equal(readFileSync(path, "utf8"), "onetwo");
    const missing = ttyWriter(join(dir, "no", "tty"));
    assert.throws(() => missing.write("x"), /ENOENT/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ttyWriter writes the rest after a short write; a write that takes nothing fails", () => {
  const got = [];
  const counts = [3, 2, 100];
  const io = {
    openSync: () => 7,
    writeSync: (fd, bytes, offset) => {
      const n = Math.min(counts.shift(), bytes.length - offset);
      got.push(bytes.subarray(offset, offset + n).toString());
      return n;
    },
    closeSync: () => {},
  };
  ttyWriter("/dev/tty", io).write("\x1b]7577;é:mac=0\x1b\\");
  assert.equal(got.join(""), "\x1b]7577;é:mac=0\x1b\\");
  assert.equal(got.length, 3);
  const stuck = ttyWriter("/dev/tty", { ...io, writeSync: () => 0 });
  assert.throws(() => stuck.write("abc"), /took no bytes/);
});

test("ttyWriter opens the terminal again after a failed write, and survives a failed close", () => {
  const calls = [];
  let nextFd = 10;
  let failWrite = true;
  const io = {
    openSync: (path) => (calls.push(`open ${path}`), nextFd++),
    writeSync: (fd, bytes, offset) => {
      calls.push(`write ${fd} ${bytes.subarray(offset).toString()}`);
      if (failWrite) throw new Error("EIO");
      return bytes.length - offset;
    },
    closeSync: (fd) => {
      calls.push(`close ${fd}`);
      throw new Error("EBADF");
    },
  };
  const tty = ttyWriter("/dev/tty", io);
  assert.throws(() => tty.write("a"), /EIO/);
  failWrite = false;
  tty.write("b");
  tty.close();
  tty.close();
  assert.deepEqual(calls, ["open /dev/tty", "write 10 a", "close 10", "open /dev/tty", "write 11 b", "close 11"]);
});

test("the plugin entry: an id, and a setup whose cleanup ends it before anything is written", () => {
  assert.equal(plugin.id, "opencode-osc7577");
  const context = {
    ui: { router: { current: () => ({ type: "home" }) } },
    data: { session: { root: () => undefined, get: () => undefined } },
  };
  const before = process.listenerCount("SIGCONT");
  const cleanup = plugin.setup(context);
  assert.equal(process.listenerCount("SIGCONT"), before + 1);
  // Before the token is known: nothing reaches the terminal of whoever runs the tests.
  cleanup();
  assert.equal(process.listenerCount("SIGCONT"), before);
});
