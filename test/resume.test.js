import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createResume, desiredRecord, encodeReport, serverFrom } from "../src/resume.js";

// The token of the protocol's own examples.
const TOKEN = "dummy-token-replace-me";
const tick = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });
const b64 = (text) => Buffer.from(text).toString("base64");

test("a clear report is the protocol's own example", () => {
  const report = encodeReport({ pid: 74877, time: 1795543200, record: { clear: true }, token: TOKEN });
  assert.equal(
    report,
    "\x1b]7577;pid=74877:time=1795543200:clear=1:mac=c30603369f98fef581a4098be889175b0c74f0641e49f8b25f4326cb38f97c93\x1b\\",
  );
});

test("a report with argv and cwd is the protocol's lazygit example", () => {
  const report = encodeReport({
    pid: 74877,
    time: 1795543200,
    record: { argv: ["lazygit"], cwd: "/home/user/src/project" },
    token: TOKEN,
  });
  assert.equal(
    report,
    "\x1b]7577;pid=74877:time=1795543200:argv=bGF6eWdpdA==:cwd=L2hvbWUvdXNlci9zcmMvcHJvamVjdA==:mac=35cb909805c380336efd3689a125acc774a9dec8422a1d21492ebec06ca758e1\x1b\\",
  );
});

test("a session report: each argument in base64, the mac over the body and the token", () => {
  const report = encodeReport({
    pid: 10,
    time: 1795543200,
    record: { argv: ["opencode", "--session", "ses_abc"], cwd: "/Users/u/Projects/x" },
    token: TOKEN,
  });
  const body = `pid=10:time=1795543200:argv=b3BlbmNvZGU=,LS1zZXNzaW9u,c2VzX2FiYw==:cwd=${b64("/Users/u/Projects/x")}`;
  const mac = createHash("sha256").update(`${body}:${TOKEN}`).digest("hex");
  assert.equal(report, `\x1b]7577;${body}:mac=${mac}\x1b\\`);
  assert.ok(!report.includes(TOKEN), "the token itself is never sent");
});

test("no report the protocol forbids is built", () => {
  const ok = { argv: ["opencode"] };
  const build = (over) => encodeReport({ pid: 1, time: 1, record: ok, token: TOKEN, ...over });
  assert.ok(build({}));
  assert.equal(build({ token: "" }), undefined);
  assert.equal(build({ pid: 0 }), undefined);
  assert.equal(build({ pid: 1.5 }), undefined);
  assert.equal(build({ time: 0 }), undefined);
  assert.equal(build({ record: { argv: [] } }), undefined);
  assert.equal(build({ record: { argv: [""] } }), undefined, "an empty program");
  assert.equal(build({ record: { argv: ["-x"] } }), undefined, "a program that looks like a flag");
  assert.equal(build({ record: { argv: ["./opencode"] } }), undefined, "a relative path");
  assert.ok(build({ record: { argv: ["/opt/homebrew/bin/opencode"] } }), "an absolute path");
  assert.equal(build({ record: { argv: ["opencode", "a\nb"] } }), undefined, "a control character");
  assert.equal(build({ record: { argv: ["opencode", "a\u0085b"] } }), undefined, "a C1 control character");
  assert.equal(build({ record: { argv: ["opencode"], cwd: "rel" } }), undefined, "a relative cwd");
  assert.equal(build({ record: { argv: ["opencode"], cwd: "/a\tb" } }), undefined);
  assert.equal(build({ record: { argv: ["opencode", "x".repeat(2000)] } }), undefined, "longer than 2048 bytes");
});

test("an empty argument after the program is allowed", () => {
  assert.match(
    encodeReport({ pid: 1, time: 1, record: { argv: ["opencode", ""] }, token: TOKEN }),
    /argv=b3BlbmNvZGU=,:/,
  );
});

test("the record: the root session in its directory, otherwise clear", () => {
  assert.deepEqual(desiredRecord({ root: "ses_1", directory: "/p" }), {
    argv: ["opencode", "--session", "ses_1"],
    cwd: "/p",
  });
  assert.deepEqual(desiredRecord({ root: "ses_1" }), { argv: ["opencode", "--session", "ses_1"] });
  assert.deepEqual(desiredRecord({}), { clear: true });
  assert.deepEqual(desiredRecord({ root: "ses_1", tabs: true }), { clear: true });
  // Rex's rule takes 1 to 128 letters, digits and underscores
  assert.deepEqual(desiredRecord({ root: "ses-1" }), { clear: true });
  assert.deepEqual(desiredRecord({ root: "s".repeat(129) }), { clear: true });
});

test("a TUI started against another server comes back to that server, in its own directory", () => {
  // The session's directory is on the server's machine: no cwd, so the terminal uses the TUI's.
  assert.deepEqual(desiredRecord({ root: "ses_1", directory: "/home/remote/app", server: "http://devbox:4096" }), {
    argv: ["opencode", "--server", "http://devbox:4096", "--session", "ses_1"],
  });
});

test("the server comes from --server, never from the value of another flag", () => {
  assert.equal(serverFrom([]), undefined);
  assert.equal(serverFrom(["--session", "ses_1"]), undefined);
  assert.equal(serverFrom(["--server", "http://a:1", "-s", "ses_1"]), "http://a:1");
  assert.equal(serverFrom(["--server=http://b:2"]), "http://b:2");
  assert.equal(serverFrom(["--server", "http://a:1", "--server=http://b:2"]), "http://b:2", "the last one counts");
  assert.equal(serverFrom(["--prompt", "--server"]), undefined, "a prompt that reads --server");
  assert.equal(serverFrom(["-p", "--server", "--server", "http://c:3"]), "http://c:3");
  assert.equal(serverFrom(["--", "--server", "http://a:1"]), undefined);
  assert.equal(serverFrom(["--server"]), undefined);
  assert.equal(serverFrom(["--server="]), undefined);
});

function harness(options = {}) {
  const token = "token" in options ? options.token : TOKEN;
  const { write } = options;
  const writes = [];
  let t = 1_795_543_200_000;
  const resume = createResume({
    pid: 42,
    token: () => token,
    write: write ?? ((report) => writes.push(report)),
    now: () => t,
  });
  return { resume, writes, advance: (ms) => (t += ms) };
}

test("a wanted record waits for the token, then goes once", async () => {
  const { resume, writes } = harness();
  resume.want({ argv: ["opencode", "--session", "ses_1"] });
  assert.equal(writes.length, 0);
  await tick();
  assert.equal(writes.length, 1);
  resume.want({ argv: ["opencode", "--session", "ses_1"] });
  assert.equal(writes.length, 1, "the same record is not sent again");
  resume.want({ clear: true });
  resume.want({ argv: ["opencode", "--session", "ses_2"] });
  assert.equal(writes.length, 3);
  assert.match(writes[1], /:clear=1:mac=/);
  assert.match(writes[2], new RegExp(b64("ses_2")));
});

test("only the record wanted last goes out once the token is known", async () => {
  const { resume, writes } = harness();
  resume.want({ clear: true });
  resume.want({ argv: ["opencode", "--session", "ses_1"] });
  await tick();
  assert.equal(writes.length, 1);
  assert.match(writes[0], /:argv=/);
});

test("without a token nothing is written", async () => {
  for (const token of [undefined, null, ""]) {
    const { resume, writes } = harness({ token });
    await tick();
    resume.want({ argv: ["opencode", "--session", "ses_1"] });
    resume.refresh();
    assert.equal(writes.length, 0);
  }
});

test("a token that cannot be read writes nothing", async () => {
  const writes = [];
  const resume = createResume({
    pid: 42,
    token: () => Promise.reject(new Error("ps failed")),
    write: (report) => writes.push(report),
  });
  resume.want({ argv: ["opencode"] });
  await tick();
  await tick();
  assert.equal(writes.length, 0);
});

test("time never goes back, so the terminal does not drop a later report as older", async () => {
  const { resume, writes, advance } = harness();
  await tick();
  resume.want({ argv: ["opencode", "--session", "ses_1"] });
  advance(-60_000);
  resume.want({ argv: ["opencode", "--session", "ses_2"] });
  const times = writes.map((w) => Number(/time=(\d+)/.exec(w)[1]));
  assert.equal(times[1], times[0]);
});

test("a command that cannot be reported clears the earlier one", async () => {
  const { resume, writes } = harness();
  await tick();
  resume.want({ argv: ["opencode", "--session", "ses_1"] });
  resume.want({ argv: ["opencode", "--session", "x".repeat(3000)] });
  assert.equal(writes.length, 2);
  assert.match(writes[1], /:clear=1:mac=/);
});

test("refresh sends the same record again, with the current time", async () => {
  const { resume, writes, advance } = harness();
  await tick();
  resume.refresh();
  assert.equal(writes.length, 0, "nothing wanted yet");
  resume.want({ argv: ["opencode", "--session", "ses_1"] });
  advance(90_000);
  resume.refresh();
  assert.equal(writes.length, 2);
  const argvOf = (report) => /:argv=[^:]*/.exec(report)[0];
  assert.equal(argvOf(writes[1]), argvOf(writes[0]));
  assert.equal(Number(/time=(\d+)/.exec(writes[1])[1]) - Number(/time=(\d+)/.exec(writes[0])[1]), 90);
});

test("a failing write is tried again with the next change; close stops everything", async () => {
  let fail = true;
  const writes = [];
  const { resume } = harness({
    write: (r) => {
      if (fail) throw new Error("EIO");
      writes.push(r);
    },
  });
  await tick();
  resume.want({ argv: ["opencode", "--session", "ses_1"] });
  fail = false;
  resume.want({ argv: ["opencode", "--session", "ses_1"] });
  assert.equal(writes.length, 1);
  resume.close();
  resume.want({ argv: ["opencode", "--session", "ses_9"] });
  resume.refresh();
  assert.equal(writes.length, 1);
});
