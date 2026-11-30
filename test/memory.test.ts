// Memory: parsing a sample (real sysctl / vm_stat output from this Mac), the stream framing, the sharer's LaunchAgent
// and setup command, socket failures, the feeds behind an injectable runner (nothing runs sh or opens a socket), the
// settings, the key's view and image, the PI row.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { hostLabel, memoryView } from "../src/actions/logic.ts";
import { memoryHost, memoryLabel } from "../src/actions/settings.ts";
import { awakeLine, localAwakeLine, memoryLine } from "../src/pi-core.ts";
import { memoryKey, PRESSURE_FILL } from "../src/render/keys.ts";
import { C, gbNumber } from "../src/render/kit.ts";
import {
  chipName,
  type FeedProcess,
  fetchProblem,
  LOCAL_SCRIPT,
  Memory,
  type MemoryRunner,
  parseMemory,
  parseTarget,
  SAMPLE_COMMAND,
  SHARE_LABEL,
  SHARE_PORT,
  sharerPlist,
  sharerSetupCommand,
  takeSamples,
  usableAddresses,
} from "../src/system/memory.ts";
import { AWAKE_PORT, awakePlist, awakeRequest, awakeScript, awakeSetupCommand, AwakeTokens, parseAwakeReply } from "../src/system/awake-remote.ts";


const GB = 1024 ** 3;

// `sysctl hw.memsize machdep.cpu.brand_string kern.memorystatus_vm_pressure_level vm.swapusage; vm_stat` on an M5
// MacBook Pro with 16 GB (vm_stat trimmed to the lines that matter plus a few others).
const SAMPLE = `hw.memsize: 17179869184
machdep.cpu.brand_string: Apple M5
kern.memorystatus_vm_pressure_level: 1
vm.swapusage: total = 2048.00M  used = 1394.38M  free = 653.62M  (encrypted)
Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                    34744.
Pages active:                                 335694.
Pages inactive:                               332692.
Pages wired down:                             165068.
Pages purgeable:                                8830.
"Translation faults":                      470824839.
File-backed pages:                            188322.
Anonymous pages:                              482472.
Pages stored in compressor:                   427508.
Pages occupied by compressor:                 121659.
Swapouts:                                     264204.`;

const PAGE = 16384;

describe("parseMemory", () => {
  it("reads Memory Used the way Activity Monitor counts it", () => {
    const m = parseMemory(SAMPLE)!;
    assert.equal(m.total, 16 * GB);
    assert.equal(m.app, (482472 - 8830) * PAGE);
    assert.equal(m.wired, 165068 * PAGE);
    assert.equal(m.compressed, 121659 * PAGE);
    assert.equal(m.used, m.app + m.wired + m.compressed);
    assert.equal(m.cached, (188322 + 8830) * PAGE);
    assert.equal(m.swapTotal, 2048 * 1024 ** 2);
    assert.equal(m.swapUsed, Math.round(1394.38 * 1024 ** 2));
    assert.equal(m.pressure, "normal");
    assert.equal(m.chip, "M5");
    assert.equal(gbNumber(m.used), "11.6");
  });

  it("reads memory pressure levels", () => {
    const at = (level: string) => parseMemory(SAMPLE.replace("vm_pressure_level: 1", `vm_pressure_level: ${level}`))!.pressure;
    assert.equal(at("2"), "warning");
    assert.equal(at("4"), "critical");
    assert.equal(at("7"), "normal");
  });

  it("copes with missing extras (no chip, no swap line) but not without the essentials", () => {
    const bare = SAMPLE.replace(/^machdep.*\n/m, "").replace(/^vm\.swapusage.*\n/m, "");
    const m = parseMemory(bare)!;
    assert.equal(m.chip, undefined);
    assert.equal(m.swapUsed, 0);
    assert.equal(parseMemory(SAMPLE.replace(/^hw\.memsize.*\n/m, "")), undefined);
    assert.equal(parseMemory(SAMPLE.replace(/^Anonymous pages.*\n/m, "")), undefined);
    assert.equal(parseMemory(""), undefined);
  });

  it("names chips", () => {
    assert.equal(chipName("Apple M4 Pro"), "M4 Pro");
    assert.equal(chipName("Intel(R) Core(TM) i9-9980HK CPU @ 2.40GHz"), "Intel(R) Core(TM) i9-9980HK CPU @ 2.40GHz");
    assert.equal(chipName("  "), undefined);
  });
});

describe("takeSamples", () => {
  it("frames samples between the markers across chunks and drops noise", () => {
    let r = takeSamples("Last login: today\n@@CCMEM\nhw.memsize: 1\n");
    assert.deepEqual(r.samples, []);
    r = takeSamples(`${r.rest}vm\n@@END\n@@CCMEM\nsecond\n@@END\n@@CC`);
    assert.deepEqual(r.samples, ["hw.memsize: 1\nvm", "second"]);
    assert.ok(r.rest.endsWith("@@CC"), "keeps a split marker");
    r = takeSamples(`${r.rest}MEM\nthird\n@@END\n`);
    assert.deepEqual(r.samples, ["third"]);
  });
});

describe("the sharer on the other Mac", () => {
  it("is a socket-activated LaunchAgent that only prints the sample", () => {
    const plist = sharerPlist();
    assert.ok(plist.includes(`<string>${SHARE_LABEL}</string>`));
    assert.ok(plist.includes("<key>inetdCompatibility</key><dict><key>Wait</key><false/></dict>"));
    assert.ok(plist.includes(`<key>SockServiceName</key><string>${SHARE_PORT}</string>`));
    assert.ok(plist.includes("2&gt;/dev/null"), "the command is XML-escaped");
    assert.ok(!/[<>&](?![a-zA-Z!?/]|amp;|gt;|lt;)/.test(plist.replace(/<[^>]*>/g, "")), "no raw < > & in text");
    const cmd = /<string>-c<\/string><string>([^<]*)<\/string>/.exec(plist)![1]!.replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    assert.equal(cmd, SAMPLE_COMMAND);
    assert.ok(LOCAL_SCRIPT.includes(SAMPLE_COMMAND), "this Mac reads the same sample");
  });

  it("the setup command writes the plist and (re)loads it for the logged-in user", () => {
    const c = sharerSetupCommand(5000);
    assert.ok(c.startsWith("mkdir -p ~/Library/LaunchAgents && cat > ~/Library/LaunchAgents/com.local.claudecode.memshare.plist <<'PLIST'\n"));
    assert.ok(c.includes("<string>5000</string>"));
    assert.ok(c.includes("\nPLIST\nlaunchctl bootout gui/$(id -u)/com.local.claudecode.memshare 2>/dev/null; launchctl bootstrap gui/$(id -u) "));
  });

  it("targets: name or address, optional port", () => {
    assert.deepEqual(parseTarget("MacBook-Pro-M4.local"), { host: "MacBook-Pro-M4.local", port: SHARE_PORT });
    assert.deepEqual(parseTarget("192.168.180.120:5000"), { host: "192.168.180.120", port: 5000 });
    assert.deepEqual(parseTarget("[fe80::1%en0]:5000"), { host: "fe80::1%en0", port: 5000 });
    assert.deepEqual(parseTarget("[::1]"), { host: "::1", port: SHARE_PORT });
  });

  it("refused = not shared yet; no name / no route / no answer = offline", () => {
    const e = (code: string) => Object.assign(new Error(code), { code });
    assert.equal(fetchProblem(e("ECONNREFUSED")), "not-shared");
    for (const c of ["ENOTFOUND", "ETIMEDOUT", "EHOSTUNREACH", "EHOSTDOWN", "ECONNRESET"]) assert.equal(fetchProblem(e(c)), "offline", c);
    assert.equal(fetchProblem(new Error("weird")), "error");
    const agg = Object.assign(new AggregateError([e("ETIMEDOUT"), e("ECONNREFUSED")]), { code: "ETIMEDOUT" });
    assert.equal(fetchProblem(agg), "not-shared", "one address refused: the Mac is up");
  });

  it("tries IPv4 first and skips link-local IPv6 it can't route", () => {
    // What MacBook-Pro-M4.local resolves to.
    const found = [
      { address: "fe80::cef:9539:c2d:bd5e", family: 6 },
      { address: "192.168.180.120", family: 4 },
      { address: "fd00::1", family: 6 },
      { address: "fe80::1%en0", family: 6 },
    ];
    assert.deepEqual(
      usableAddresses(found).map((a) => a.address),
      ["192.168.180.120", "fd00::1", "fe80::1%en0"],
    );
  });
});

// ── Feeds (fake processes) ──────────────────────────────────────────────────────────────────────────────

class FakeProc implements FeedProcess {
  out: Array<(c: string) => void> = [];
  err: Array<(c: string) => void> = [];
  exit: Array<(c: number | null) => void> = [];
  killed = false;
  file: string;
  args: string[];
  constructor(file: string, args: string[]) {
    this.file = file;
    this.args = args;
  }
  onStdout(fn: (c: string) => void) {
    this.out.push(fn);
  }
  onStderr(fn: (c: string) => void) {
    this.err.push(fn);
  }
  onExit(fn: (c: number | null) => void) {
    this.exit.push(fn);
  }
  kill() {
    this.killed = true;
  }
  say(text: string) {
    for (const f of this.out) f(text);
  }
  fail(stderr: string, code = 255) {
    for (const f of this.err) f(stderr);
    for (const f of this.exit) f(code);
  }
}

type Reply = string | { code: string };

/** A fake network: memory reads take `replies` in turn (the last one repeats); the keep-awake port (47475) answers
 *  with `awake` (default: refused — not set up). */
function fakeRunner(replies: Reply[] = [], awake: { reply: Reply } = { reply: { code: "ECONNREFUSED" } }) {
  const procs: FakeProc[] = [];
  const fetches: Array<{ host: string; port: number }> = [];
  const awakeCalls: Array<{ host: string; send?: string }> = [];
  let clock = 1_800_000_000_000;
  const answer = (r: Reply | undefined): string => {
    if (r === undefined) throw Object.assign(new Error("no reply set"), { code: "ETIMEDOUT" });
    if (typeof r === "string") return r;
    throw Object.assign(new Error(`connect ${r.code}`), { code: r.code });
  };
  const runner: MemoryRunner = {
    spawn: (file, args) => {
      const p = new FakeProc(file, args);
      procs.push(p);
      return p;
    },
    fetch: async (host, port, _timeout, send) => {
      if (port === AWAKE_PORT) {
        awakeCalls.push({ host, ...(send ? { send } : {}) });
        return answer(awake.reply);
      }
      fetches.push({ host, port });
      return answer(replies.length > 1 ? replies.shift()! : replies[0]);
    },
    now: () => clock,
  };
  return { runner, procs, fetches, awakeCalls, awake, tick: (ms: number) => (clock += ms) };
}

const TOKEN = "0123456789abcdef0123456789abcdef";
const tokens = { get: () => TOKEN };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const frame = (s: string) => `@@CCMEM\n${s}\n@@END\n`;

describe("Memory feeds", () => {
  it("this Mac runs the sample loop with sh; another Mac is only read over the network", async () => {
    const { runner, procs, fetches } = fakeRunner([frame(SAMPLE)]);
    const m = new Memory(runner, { retryMs: 10_000, pollMs: 10_000 });
    m.watch(["", "MacBook-Pro-M4.local"]);
    assert.equal(procs.length, 1, "nothing is spawned for the other Mac");
    assert.deepEqual([procs[0]!.file, ...procs[0]!.args], ["/bin/sh", "-c", LOCAL_SCRIPT]);
    await sleep(0);
    assert.deepEqual(fetches, [{ host: "MacBook-Pro-M4.local", port: SHARE_PORT }]);
    assert.equal(m.state("MacBook-Pro-M4.local").status, "live");
    m.watch([]);
    assert.ok(procs[0]!.killed);
  });

  it("this Mac goes live with the first complete sample", () => {
    const { runner, procs } = fakeRunner();
    const m = new Memory(runner, { retryMs: 10_000 });
    let changes = 0;
    m.on("change", () => changes++);
    m.watch([""]);
    assert.equal(m.state("").status, "connecting");
    procs[0]!.say(frame(SAMPLE).slice(0, 40));
    assert.equal(m.state("").status, "connecting", "half a sample isn't one");
    procs[0]!.say(frame(SAMPLE).slice(40));
    const s = m.state("");
    assert.equal(s.status, "live");
    assert.equal(s.stats?.chip, "M5");
    assert.ok(changes >= 1);
    m.watch([]);
  });

  it("this Mac: a loop that dies or goes quiet starts again", async () => {
    const { runner, procs } = fakeRunner();
    const m = new Memory(runner, { retryMs: 10, quietMs: 20 });
    m.watch([""]);
    procs[0]!.fail("sh: vm_stat: not found", 127);
    assert.equal(m.state("").status, "error");
    assert.equal(m.state("").error, "sh: vm_stat: not found");
    await sleep(25);
    assert.equal(procs.length, 2, "started again after the back-off");
    await sleep(40);
    assert.ok(procs[1]!.killed, "quiet loop killed");
    m.watch([]);
  });

  it("another Mac that doesn't share yet: not-shared, retried with back-off, and at once on a press", async () => {
    const { runner, fetches } = fakeRunner([{ code: "ECONNREFUSED" }]);
    const m = new Memory(runner, { retryMs: 20, retryMaxMs: 40, pollMs: 1000 });
    m.watch(["m4.local"]);
    await sleep(0);
    assert.equal(m.state("m4.local").status, "not-shared");
    await sleep(30);
    assert.equal(fetches.length, 2, "retried after the back-off");
    assert.equal(m.state("m4.local").status, "not-shared", "keeps saying why while it retries");
    m.restart("m4.local");
    assert.equal(m.state("m4.local").status, "connecting");
    assert.equal(fetches.length, 3, "a press reads at once");
    m.watch([]);
  });

  it("another Mac: one missed read keeps the key live, the next one takes it down", async () => {
    const { runner, tick } = fakeRunner([frame(SAMPLE), { code: "EHOSTDOWN" }]);
    const m = new Memory(runner, { retryMs: 1000, pollMs: 10 });
    m.watch(["m4.local"]);
    await sleep(0);
    assert.equal(m.state("m4.local").status, "live");
    await sleep(15); // second read fails, still recent
    assert.equal(m.state("m4.local").status, "live");
    tick(1000);
    await sleep(15);
    assert.equal(m.state("m4.local").status, "offline");
    assert.equal(m.state("m4.local").stats, undefined, "no stale numbers on the key");
    m.watch([]);
  });

  it("another Mac that answers something else is an error, not live", async () => {
    const { runner } = fakeRunner(["SSH-2.0-OpenSSH_9.9\r\n"]);
    const m = new Memory(runner, { retryMs: 1000 });
    m.watch(["m4.local:22"]);
    await sleep(0);
    assert.equal(m.state("m4.local:22").status, "error");
    m.watch([]);
  });

  it("stops once no key shows the Mac (a late reply is dropped)", async () => {
    const { runner, fetches } = fakeRunner([{ code: "ECONNREFUSED" }]);
    const m = new Memory(runner, { retryMs: 10 });
    m.watch(["m4.local"]);
    m.watch([]);
    await sleep(30);
    assert.equal(fetches.length, 1);
    assert.equal(m.state("m4.local").status, "connecting");
  });
});

// ── Settings, view, image, PI ───────────────────────────────────────────────────────────────────────────

describe("Memory settings", () => {
  it("takes a network name or address (optional port), empty for this Mac", () => {
    assert.equal(memoryHost(undefined), "");
    assert.equal(memoryHost({ host: "  " }), "");
    assert.equal(memoryHost({ host: " MacBook-Pro-M4.local " }), "MacBook-Pro-M4.local");
    assert.equal(memoryHost({ host: "admin@MacBook-Pro-M4.local" }), "MacBook-Pro-M4.local", "an SSH address pasted in: nothing logs in");
    assert.equal(memoryHost({ host: "192.168.180.120:5000" }), "192.168.180.120:5000");
    assert.equal(memoryHost({ host: "[fe80::1%en0]:5000" }), "[fe80::1%en0]:5000");
    for (const bad of ["-oX", "a b", "m4;rm", "m4$(x)", "m4/x", "m4:99999", "ssh://m4"]) assert.equal(memoryHost({ host: bad }), undefined, bad);
    assert.equal(memoryLabel({ label: " M4 " }), "M4");
  });
});

describe("memoryView", () => {
  const live = (pressure: "normal" | "warning" | "critical", swapGb = 1.4) => ({ host: "", status: "live" as const, stats: { ...parseMemory(SAMPLE)!, pressure, swapUsed: swapGb * GB } });

  it("shows %, used / total and swap", () => {
    const v = memoryView(live("normal"), "", "");
    assert.equal(v.label, "M5");
    assert.equal(Math.round(v.percent!), 73);
    assert.equal(v.line1, "11.6 / 16 GB");
    assert.equal(v.line2, "Swap 1.4 GB");
    assert.equal(v.pressure, "normal");
    assert.equal(v.attention, false);
    assert.equal(memoryView(live("normal", 0), "", "").line2, undefined, "no swap line without swap");
  });

  it("says when memory pressure is up", () => {
    assert.equal(memoryView(live("warning"), "", "").line2, "Pressure high");
    assert.equal(memoryView(live("critical"), "", "").line2, "Pressure critical");
  });

  it("labels: the key's own, else the chip, else the host", () => {
    assert.equal(memoryView(live("normal"), "Laptop", "").label, "Laptop");
    assert.equal(memoryView({ host: "MacBook-Pro-M4.local", status: "connecting" }, "", "MacBook-Pro-M4.local").label, "MacBook-Pro-M4");
    assert.equal(memoryView(undefined, "", "").label, "This Mac");
    assert.equal(hostLabel("m4.local:5000"), "m4");
  });

  it("problems: a Mac that doesn't share yet and a bad name need the user, offline doesn't", () => {
    assert.deepEqual(memoryView({ host: "m4", status: "not-shared" }, "M4", "m4"), { label: "M4", line1: "Not shared", line2: "yet", attention: true });
    assert.deepEqual(memoryView({ host: "m4", status: "offline" }, "M4", "m4"), { label: "M4", line1: "Offline", attention: false });
    assert.deepEqual(memoryView(undefined, "", undefined), { label: "Memory", line1: "Check host", attention: true });
  });

  it("draws the bar in the pressure colour", () => {
    const svg = memoryKey(memoryView(live("warning"), "", ""));
    assert.ok(svg.includes(`fill="${PRESSURE_FILL.warning}"`));
    assert.ok(svg.includes(">73%<"));
    assert.ok(memoryKey(memoryView({ host: "m4", status: "offline" }, "M4", "m4")).includes(">—<"));
  });
});

describe("memoryLine (PI)", () => {
  it("offers the setup command (with the key's port) while the Mac doesn't share", () => {
    const l = memoryLine("m4.local", { host: "m4.local", status: "not-shared", error: "connect ECONNREFUSED" });
    assert.equal(l.status, "not-shared");
    assert.equal(l.fixCommand, sharerSetupCommand());
    assert.equal(memoryLine("m4.local:5000", { host: "m4.local:5000", status: "not-shared" }).fixCommand, sharerSetupCommand(5000));
    assert.equal(memoryLine("m4.local", { host: "m4.local", status: "offline" }).fixCommand, undefined);
  });

  it("describes a live reading and a bad host", () => {
    const l = memoryLine("", { host: "", status: "live", stats: parseMemory(SAMPLE)! });
    assert.equal(l.text, "11.6 of 16 GB used (73 %)");
    assert.equal(l.fixCommand, undefined);
    assert.equal(memoryLine(undefined, undefined).status, "invalid");
  });
});

// ── Keep awake (another Mac) ──────────────────────────────────────────────────────────────────────────────

describe("keep-awake control on the other Mac", () => {
  it("is a root daemon that runs fixed pmset commands, only for this deck's token", () => {
    const script = awakeScript(TOKEN);
    assert.ok(script.includes(`[ "$tok" = "${TOKEN}" ]`));
    assert.ok(script.includes("on) /usr/bin/pmset -a disablesleep 1"));
    assert.ok(script.includes("off) /usr/bin/pmset -a disablesleep 0"));
    assert.ok(script.includes("read -r -t 5 tok cmd"), "never waits forever for a client");
    assert.throws(() => awakeScript("x; rm -rf /"), /bad token/);
    const plist = awakePlist(TOKEN);
    assert.ok(plist.includes(`<key>SockServiceName</key><string>${AWAKE_PORT}</string>`));
    assert.ok(plist.includes("&gt;/dev/null"), "XML-escaped");
    const setup = awakeSetupCommand(TOKEN);
    assert.ok(!setup.includes("\n"), "one line: a pasted sudo prompt can't swallow the line that starts the daemon");
    assert.ok(setup.startsWith("printf '%s\\n' '<?xml version=\"1.0\" encoding=\"UTF-8\"?>' "));
    assert.ok(setup.includes(" | sudo tee /Library/LaunchDaemons/com.local.claudecode.awake.plist >/dev/null && { "));
    assert.ok(setup.includes("sudo launchctl bootstrap system /Library/LaunchDaemons/com.local.claudecode.awake.plist"));
  });

  it("speaks one line each way", () => {
    assert.equal(awakeRequest("status"), "- status\n", "the state isn't secret");
    assert.equal(awakeRequest("on", TOKEN), `${TOKEN} on\n`);
    assert.equal(parseAwakeReply(" SleepDisabled\t\t1\n"), true);
    assert.equal(parseAwakeReply(" SleepDisabled\t\t0\n"), false);
    assert.equal(parseAwakeReply("nope"), undefined);
  });

  it("keeps one random token per Mac in a private file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-awake-"));
    try {
      const file = path.join(dir, "awake-tokens.json");
      const t = new AwakeTokens(file);
      const a = t.get("MacBook-Pro-M4.local");
      assert.match(a, /^[0-9a-f]{32}$/);
      assert.equal(t.get("macbook-pro-m4.local:47474"), a, "same Mac, any port or case");
      assert.notEqual(t.get("other.local"), a);
      assert.equal(new AwakeTokens(file).get("MacBook-Pro-M4.local"), a, "kept");
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Memory: keep awake", () => {
  it("reads the state with each refresh; not set up = refused", async () => {
    const net = fakeRunner([frame(SAMPLE)], { reply: " SleepDisabled\t\t1\n" });
    const m = new Memory(net.runner, { retryMs: 10_000, pollMs: 10_000 }, tokens);
    m.watch(["m4.local"]);
    await sleep(5);
    assert.equal(m.state("m4.local").awake, true);
    assert.equal(m.state("m4.local").awakeReady, true);
    assert.deepEqual(net.awakeCalls, [{ host: "m4.local", send: "- status\n" }]);
    m.watch([]);

    const off = fakeRunner([frame(SAMPLE)]);
    const m2 = new Memory(off.runner, { retryMs: 10_000, pollMs: 10_000 }, tokens);
    m2.watch(["m4.local"]);
    await sleep(5);
    assert.equal(m2.state("m4.local").awakeReady, false);
    assert.equal(m2.state("m4.local").awake, undefined);
    m2.watch([]);
  });

  it("switches with the token and shows what the Mac reports", async () => {
    const net = fakeRunner([frame(SAMPLE)], { reply: " SleepDisabled\t\t0\n" });
    const m = new Memory(net.runner, { retryMs: 10_000, pollMs: 10_000 }, tokens);
    m.watch(["m4.local"]);
    await sleep(5);
    net.awake.reply = " SleepDisabled\t\t1\n";
    assert.deepEqual(await m.setAwake("m4.local", true), { ok: true, awake: true });
    assert.equal(net.awakeCalls.at(-1)!.send, `${TOKEN} on\n`);
    assert.equal(m.state("m4.local").awake, true);
    assert.equal(memoryView(m.state("m4.local"), "M4", "m4.local").awake, true);
    net.awake.reply = { code: "ECONNREFUSED" };
    const r = await m.setAwake("m4.local", false);
    assert.equal(r.ok, false);
    assert.equal(r.ok === false && r.problem, "not-set-up");
    m.watch([]);
  });

  it("draws the cup and moves the bar below it", () => {
    const st = { host: "m4", status: "live" as const, stats: parseMemory(SAMPLE)!, awake: true };
    const svg = memoryKey(memoryView(st, "M4", "m4"));
    assert.ok(svg.includes(`stroke="${C.accent}"`), "coral cup");
    assert.ok(svg.includes(`y="46"`), "bar starts below the cup");
    assert.ok(!memoryKey(memoryView({ ...st, awake: false }, "M4", "m4")).includes(`y="46"`));
  });

  it("the settings page offers the setup command until the Mac answers", () => {
    const missing = awakeLine("m4.local", { host: "m4.local", status: "live", awakeReady: false }, TOKEN);
    assert.equal(missing.fixCommand, awakeSetupCommand(TOKEN));
    assert.equal(awakeLine("m4.local", { host: "m4.local", status: "live", awake: true, awakeReady: true }, TOKEN).on, true);
    assert.equal(awakeLine("m4.local", { host: "m4.local", status: "live", awake: false, awakeReady: true }, TOKEN).fixCommand, undefined);
    assert.equal(memoryLine("", { host: "", status: "live", stats: parseMemory(SAMPLE)! }, TOKEN).awake, undefined, "not for this Mac");
  });
});

describe("Memory: this Mac keeps awake with KeepingYouAwake", () => {
  it("the settings page shows KeepingYouAwake's state for this Mac's key", () => {
    const live = { host: "", status: "live" as const, stats: parseMemory(SAMPLE)! };
    assert.equal(memoryLine("", live, undefined, { installed: true, running: true, active: true }).awake?.on, true);
    assert.match(localAwakeLine({ installed: true, running: true, active: false }).text, /^Off/);
    assert.match(localAwakeLine({ installed: false, running: false, active: false }).text, /isn't installed/);
    assert.equal(memoryLine("", live).awake, undefined, "nothing to say without KeepingYouAwake's state");
  });
});
