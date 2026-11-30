// Memory (not in the Codex plugin): how much RAM a Mac uses — this one, or another Mac on the network.
//   • A sample is the output of
//       sysctl hw.memsize machdep.cpu.brand_string kern.memorystatus_vm_pressure_level vm.swapusage; vm_stat
//     between "@@CCMEM" / "@@END" lines.
//   • This Mac: one long-lived /bin/sh loop prints a sample every few seconds (killed when no key shows it).
//   • Another Mac shares its memory without anyone logging in: a LaunchAgent there (sharerSetupCommand — run once on
//     that Mac) has launchd listen on SHARE_PORT and, for every connection, run the sample command with its output on
//     the socket (inetd style: no server process, nothing installed but the plist; read-only, it never reads what the
//     client sends). The plugin connects to "<name>.local:47474" every 30 s and reads until the socket closes.
//     Connection refused = the Mac is there but doesn't share (the PI offers the setup command).
//   • "Used" is Activity Monitor's Memory Used: App Memory (anonymous − purgeable pages) + Wired + Compressed.
//     Memory pressure is the kernel's level (normal / warning / critical), as Activity Monitor colours it.
// A feed runs only while a Memory key for its Mac is visible; a failing one retries after a back-off (a press tries
// again at once). Everything goes through an injectable runner: tests never run sh or open sockets.

import { spawn } from "node:child_process";
import dns from "node:dns/promises";
import { AWAKE_PORT, awakeRequest, AwakeTokens, parseAwakeReply } from "./awake-remote.ts";
import { EventEmitter } from "node:events";
import net from "node:net";

/** Seconds between samples: this Mac, another Mac (also the longest wait between retries while it can't be read). */
export const MEMORY_INTERVAL_S = 3;
export const REMOTE_INTERVAL_S = 30;
/** The port a sharing Mac listens on, its LaunchAgent and its Bonjour service type (_ccdeck-mem._tcp). */
export const SHARE_PORT = 47474;
export const SHARE_LABEL = "com.local.claudecode.memshare";
export const SHARE_SERVICE = "ccdeck-mem";
const BEGIN = "@@CCMEM";
const END = "@@END";

/** One sample (absolute paths: launchd's PATH is minimal). */
export const SAMPLE_COMMAND =
  `echo ${BEGIN}; /usr/sbin/sysctl hw.memsize machdep.cpu.brand_string kern.memorystatus_vm_pressure_level vm.swapusage 2>/dev/null; ` +
  `/usr/bin/vm_stat; echo ${END}`;

/** This Mac's loop. */
export const LOCAL_SCRIPT = `while :; do ${SAMPLE_COMMAND}; sleep ${MEMORY_INTERVAL_S}; done`;

const xml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The sharing Mac's LaunchAgent: launchd listens on `port` (IPv4 + IPv6), announces it with Bonjour and runs the
 *  sample command per connection. */
export function sharerPlist(port = SHARE_PORT): string {
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">`,
    `<plist version="1.0"><dict>`,
    `<key>Label</key><string>${SHARE_LABEL}</string>`,
    `<key>ProgramArguments</key><array><string>/bin/sh</string><string>-c</string><string>${xml(SAMPLE_COMMAND)}</string></array>`,
    `<key>inetdCompatibility</key><dict><key>Wait</key><false/></dict>`,
    `<key>Sockets</key><dict><key>Listeners</key><dict><key>SockServiceName</key><string>${port}</string><key>Bonjour</key><string>${SHARE_SERVICE}</string></dict></dict>`,
    `</dict></plist>`,
  ].join("\n");
}

const AGENT = `~/Library/LaunchAgents/${SHARE_LABEL}.plist`;

/** What to run once on the other Mac (Terminal, as the user who is logged in there) to share its memory. */
export function sharerSetupCommand(port = SHARE_PORT): string {
  return [
    `mkdir -p ~/Library/LaunchAgents && cat > ${AGENT} <<'PLIST'`,
    sharerPlist(port),
    `PLIST`,
    `launchctl bootout gui/$(id -u)/${SHARE_LABEL} 2>/dev/null; launchctl bootstrap gui/$(id -u) ${AGENT} && echo "Sharing this Mac's memory on port ${port}"`,
  ].join("\n");
}

/** Stops sharing (on the other Mac). */
export const SHARER_REMOVE_COMMAND = `launchctl bootout gui/$(id -u)/${SHARE_LABEL}; rm ${AGENT}`;

/** "MacBook-Pro-M4.local" / "192.168.1.20:5000" / "[fe80::1]:5000" → host + port (default SHARE_PORT). */
export function parseTarget(target: string): { host: string; port: number } {
  const v6 = /^\[([^\]]+)\](?::(\d+))?$/.exec(target);
  if (v6) return { host: v6[1]!, port: Number(v6[2] ?? SHARE_PORT) };
  const m = /^([^:]+):(\d+)$/.exec(target);
  return m ? { host: m[1]!, port: Number(m[2]) } : { host: target, port: SHARE_PORT };
}

// ── Parsing (pure) ──────────────────────────────────────────────────────────────────────────────────────

export type Pressure = "normal" | "warning" | "critical";

export interface MemoryStats {
  /** Installed RAM (bytes). */
  total: number;
  /** Memory Used (Activity Monitor): app + wired + compressed (bytes). */
  used: number;
  app: number;
  wired: number;
  compressed: number;
  /** File cache (file-backed + purgeable), bytes. */
  cached: number;
  swapUsed: number;
  swapTotal: number;
  pressure: Pressure;
  /** "M4", "M4 Pro" (from "Apple M4 Pro"); undefined when the Mac doesn't say. */
  chip?: string;
}

/** "2048.00M" / "1.50G" / "512.00K" → bytes. */
function sizeOf(s: string): number | undefined {
  const m = /^([\d.]+)([KMGT]?)$/i.exec(s.trim());
  if (!m) return undefined;
  const mult = { "": 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 }[m[2]!.toUpperCase() as "" | "K" | "M" | "G" | "T"];
  const v = Number(m[1]) * mult;
  return Number.isFinite(v) ? Math.round(v) : undefined;
}

/** "Apple M4 Pro" → "M4 Pro"; Intel and anything else as it is (squashed). */
export function chipName(brand: string | undefined): string | undefined {
  const b = brand?.replace(/\s+/g, " ").trim();
  if (!b) return undefined;
  return b.replace(/^Apple\s+/, "");
}

const PRESSURE: Record<string, Pressure> = { "1": "normal", "2": "warning", "4": "critical" };

/** One sample: the sysctl lines ("name: value") and vm_stat's output. Undefined when it lacks the essentials. */
export function parseMemory(sample: string): MemoryStats | undefined {
  const sys = new Map<string, string>();
  const vm = new Map<string, number>();
  let pageSize: number | undefined;
  for (const line of sample.split("\n")) {
    const ps = /page size of (\d+) bytes/.exec(line);
    if (ps) {
      pageSize = Number(ps[1]);
      continue;
    }
    const v = /^"?([A-Za-z][^:"]*?)"?:\s+(\d+)\.\s*$/.exec(line);
    if (v) {
      vm.set(v[1]!.trim(), Number(v[2]));
      continue;
    }
    const s = /^([a-z][\w.]*):\s*(.*)$/.exec(line);
    if (s) sys.set(s[1]!, s[2]!.trim());
  }
  const total = Number(sys.get("hw.memsize"));
  const pages = (k: string) => vm.get(k);
  const anon = pages("Anonymous pages");
  const wiredP = pages("Pages wired down");
  const compP = pages("Pages occupied by compressor");
  if (!(total > 0) || !pageSize || anon === undefined || wiredP === undefined || compP === undefined) return undefined;
  const purgeable = pages("Pages purgeable") ?? 0;
  const app = Math.max(0, anon - purgeable) * pageSize;
  const wired = wiredP * pageSize;
  const compressed = compP * pageSize;
  const cached = ((pages("File-backed pages") ?? 0) + purgeable) * pageSize;
  const swap = sys.get("vm.swapusage") ?? "";
  const swapTotal = sizeOf(/total\s*=\s*([\d.]+[KMGT]?)/i.exec(swap)?.[1] ?? "") ?? 0;
  const swapUsed = sizeOf(/used\s*=\s*([\d.]+[KMGT]?)/i.exec(swap)?.[1] ?? "") ?? 0;
  const out: MemoryStats = {
    total,
    used: Math.min(total, app + wired + compressed),
    app,
    wired,
    compressed,
    cached,
    swapUsed,
    swapTotal,
    pressure: PRESSURE[sys.get("kern.memorystatus_vm_pressure_level") ?? ""] ?? "normal",
  };
  const chip = chipName(sys.get("machdep.cpu.brand_string"));
  if (chip) out.chip = chip;
  return out;
}

/** Complete samples in a stream buffer (between BEGIN / END lines) and what's left over for the next chunk. */
export function takeSamples(buffer: string): { samples: string[]; rest: string } {
  const samples: string[] = [];
  let rest = buffer;
  for (;;) {
    const b = rest.indexOf(`${BEGIN}\n`);
    if (b < 0) {
      // Nothing started: keep only a possible partial marker.
      return { samples, rest: rest.slice(Math.max(0, rest.length - BEGIN.length)) };
    }
    const e = rest.indexOf(`\n${END}`, b);
    if (e < 0) return { samples, rest: rest.slice(b) };
    samples.push(rest.slice(b + BEGIN.length + 1, e));
    rest = rest.slice(e + END.length + 1);
  }
}

/** Why reading another Mac failed. */
export type FeedProblem = "not-shared" | "offline" | "error";

/** A socket error → why: refused = the Mac answers but doesn't share; no name / no route / no answer = offline. */
export function fetchProblem(err: unknown): FeedProblem {
  const e = err as { code?: unknown; errors?: unknown } | undefined;
  // Several addresses tried (AggregateError): any refusal means the Mac is up.
  if (Array.isArray(e?.errors) && e.errors.some((x) => (x as { code?: unknown })?.code === "ECONNREFUSED")) return "not-shared";
  const code = e?.code;
  if (code === "ECONNREFUSED") return "not-shared";
  if (typeof code === "string" && ["ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT", "EHOSTUNREACH", "EHOSTDOWN", "ENETUNREACH", "ENETDOWN", "ECONNRESET", "EADDRNOTAVAIL"].includes(code))
    return "offline";
  return "error";
}

// ── Runner (injectable) ─────────────────────────────────────────────────────────────────────────────────

export interface FeedProcess {
  onStdout(fn: (chunk: string) => void): void;
  onStderr(fn: (chunk: string) => void): void;
  /** The process ended (or couldn't start: code -1 with the error's message on stderr). */
  onExit(fn: (code: number | null) => void): void;
  kill(): void;
}

export interface MemoryRunner {
  spawn(file: string, args: string[]): FeedProcess;
  /** Connect, send `send` (if any), read until the other side closes; rejects with the socket error (code ETIMEDOUT
   *  after `timeoutMs`). */
  fetch(host: string, port: number, timeoutMs: number, send?: string): Promise<string>;
  now(): number;
}

const MAX_REPLY = 256 * 1024;

/**
 * Addresses worth trying, IPv4 first: a ".local" name also resolves to the Mac's link-local IPv6 address (fe80::…),
 * which can't be reached without naming the network interface — trying it first just times out.
 */
export function usableAddresses(found: Array<{ address: string; family: number }>): Array<{ address: string; family: number }> {
  return found.filter((a) => !(a.family === 6 && /^fe80:/i.test(a.address) && !a.address.includes("%"))).sort((a, b) => a.family - b.family);
}

/** Connect to one address, send `send`, and read until the other side closes. */
function readAll(address: string, port: number, timeoutMs: number, send?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = "";
    const sock = net.connect({ host: address, port });
    if (send) sock.on("connect", () => sock.write(send));
    sock.setEncoding("utf8");
    sock.setTimeout(timeoutMs, () => sock.destroy(Object.assign(new Error(`${address}:${port} didn't answer`), { code: "ETIMEDOUT" })));
    sock.on("data", (chunk: string) => {
      text += chunk;
      if (text.length > MAX_REPLY) sock.destroy(new Error("reply too long"));
    });
    sock.on("error", reject);
    sock.on("end", () => resolve(text));
  });
}

export const realRunner: MemoryRunner = {
  spawn(file, args) {
    const child = spawn(file, args, { stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    let exited = false;
    const exitFns: Array<(code: number | null) => void> = [];
    const errFns: Array<(chunk: string) => void> = [];
    const exit = (code: number | null) => {
      if (exited) return;
      exited = true;
      for (const fn of exitFns) fn(code);
    };
    child.on("error", (err) => {
      for (const fn of errFns) fn(`${err.message}\n`);
      exit(-1);
    });
    child.on("close", (code) => exit(code));
    return {
      onStdout: (fn) => void child.stdout.on("data", fn),
      onStderr: (fn) => {
        errFns.push(fn);
        child.stderr.on("data", fn);
      },
      onExit: (fn) => void exitFns.push(fn),
      kill: () => {
        if (!exited) child.kill("SIGTERM");
      },
    };
  },
  async fetch(host, port, timeoutMs, send) {
    const deadline = Date.now() + timeoutMs;
    const found = net.isIP(host) ? [{ address: host, family: net.isIP(host) }] : await dns.lookup(host, { all: true });
    const addrs = usableAddresses(found);
    if (!addrs.length) throw Object.assign(new Error(`${host} has no address this Mac can reach`), { code: "ENOTFOUND" });
    let last: unknown;
    for (const a of addrs) {
      const left = deadline - Date.now();
      if (left <= 0) break;
      try {
        return await readAll(a.address, port, left, send);
      } catch (err) {
        last = err;
        if ((err as { code?: unknown }).code === "ECONNREFUSED") break; // the Mac is up and doesn't share: no need to try more
      }
    }
    throw last ?? Object.assign(new Error(`${host}:${port} didn't answer`), { code: "ETIMEDOUT" });
  },
  now: () => Date.now(),
};

// ── Feeds ───────────────────────────────────────────────────────────────────────────────────────────────

export type MemoryStatus = "connecting" | "live" | FeedProblem;

export interface MemoryState {
  /** "" = this Mac, else "<host>[:port]" as the key's setting has it. */
  host: string;
  status: MemoryStatus;
  /** The latest sample (only while live). */
  stats?: MemoryStats;
  /** When it arrived (ms epoch). */
  at?: number;
  /** The last failure, in words. */
  error?: string;
  /** Another Mac: kept awake with sleep disabled (lid closed too); undefined = unknown. */
  awake?: boolean;
  /** Another Mac: its keep-awake control is installed (false = it refused the connection). */
  awakeReady?: boolean;
}

/** Keep the keep-awake fields of a state (a new memory sample doesn't change them). */
const awakeOf = (s: MemoryState): Pick<MemoryState, "awake" | "awakeReady"> => ({
  ...(s.awake !== undefined ? { awake: s.awake } : {}),
  ...(s.awakeReady !== undefined ? { awakeReady: s.awakeReady } : {}),
});

export interface MemoryOptions {
  /** Back-off after a failure: first wait, doubling up to the max. */
  retryMs?: number;
  retryMaxMs?: number;
  /** This Mac: a loop that stays quiet this long is restarted. */
  quietMs?: number;
  /** Another Mac: how long one read may take. */
  readTimeoutMs?: number;
  /** Another Mac: time between reads while it answers (default 30 s). */
  pollMs?: number;
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Shared state handling: start / stop, back-off, "change" events. */
abstract class Feed extends EventEmitter {
  state: MemoryState;
  protected wanted = false;
  protected timer: NodeJS.Timeout | undefined;
  protected delay: number;
  readonly host: string;
  protected readonly runner: MemoryRunner;
  protected readonly opts: Required<MemoryOptions>;

  constructor(host: string, runner: MemoryRunner, opts: Required<MemoryOptions>) {
    super();
    this.host = host;
    this.runner = runner;
    this.opts = opts;
    this.state = { host, status: "connecting" };
    this.delay = opts.retryMs;
  }

  protected set(next: MemoryState): void {
    const changed = JSON.stringify(next) !== JSON.stringify(this.state);
    this.state = next;
    if (changed) this.emit("change");
  }

  protected live(stats: MemoryStats): void {
    this.delay = this.opts.retryMs;
    this.set({ host: this.host, status: "live", stats, at: this.runner.now(), ...awakeOf(this.state) });
  }

  /** Record the keep-awake state another Mac reported. */
  noteAwake(awake: boolean | undefined, ready: boolean | undefined): void {
    const next: MemoryState = { ...this.state };
    delete next.awake;
    delete next.awakeReady;
    if (awake !== undefined) next.awake = awake;
    if (ready !== undefined) next.awakeReady = ready;
    this.set(next);
  }

  /** Show why it failed (no stale numbers) and try again after the back-off. */
  protected failed(problem: FeedProblem, error: string): void {
    this.set({ host: this.host, status: problem, error });
    this.later(this.delay);
    this.delay = Math.min(this.opts.retryMaxMs, this.delay * 2);
  }

  protected later(ms: number): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.wanted) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.begin();
    }, ms);
    this.timer.unref?.();
  }

  setWanted(on: boolean): void {
    if (on === this.wanted) return;
    this.wanted = on;
    if (on) this.begin();
    else this.end();
  }

  /** Try again now (a key press), forgetting the back-off. */
  restart(): void {
    if (!this.wanted) return;
    this.end();
    this.delay = this.opts.retryMs;
    this.set({ host: this.host, status: "connecting" });
    this.begin();
  }

  protected abstract begin(): void;

  protected end(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}

/** This Mac: a /bin/sh loop that prints a sample every few seconds. */
class LocalFeed extends Feed {
  private proc: FeedProcess | undefined;
  private buffer = "";
  private stderr = "";
  private stale: NodeJS.Timeout | undefined;

  protected begin(): void {
    if (this.proc || !this.wanted) return;
    this.buffer = "";
    this.stderr = "";
    const proc = this.runner.spawn("/bin/sh", ["-c", LOCAL_SCRIPT]);
    this.proc = proc;
    proc.onStdout((chunk) => {
      if (this.proc !== proc) return;
      const { samples, rest } = takeSamples(this.buffer + chunk);
      this.buffer = rest.length > MAX_REPLY ? "" : rest;
      for (const s of samples) {
        const stats = parseMemory(s);
        if (!stats) continue;
        this.armStale();
        this.live(stats);
      }
    });
    proc.onStderr((chunk) => {
      if (this.proc === proc) this.stderr = (this.stderr + chunk).slice(-4096);
    });
    proc.onExit((code) => {
      if (this.proc !== proc) return;
      this.proc = undefined;
      clearTimeout(this.stale);
      const last = this.stderr.trim().split("\n").pop()?.trim();
      this.failed("error", last || `exited with code ${code}`);
    });
    this.armStale();
  }

  private armStale(): void {
    clearTimeout(this.stale);
    this.stale = setTimeout(() => {
      const p = this.proc;
      if (!p) return;
      this.proc = undefined;
      p.kill();
      this.failed("error", "No sample for a while");
    }, this.opts.quietMs);
    this.stale.unref?.();
  }

  protected override end(): void {
    super.end();
    clearTimeout(this.stale);
    const p = this.proc;
    this.proc = undefined;
    p?.kill();
  }
}

/** Another Mac: one read of its sharer every few seconds. */
class RemoteFeed extends Feed {
  /** Bumped by end(): a read that comes back after it is dropped. */
  private run = 0;
  private reading = false;

  protected begin(): void {
    if (this.reading || !this.wanted) return;
    const run = this.run;
    const { host, port } = parseTarget(this.host);
    this.reading = true;
    this.runner.fetch(host, port, this.opts.readTimeoutMs).then(
      (text) => {
        if (run !== this.run) return;
        this.reading = false;
        const stats = takeSamples(text).samples.map(parseMemory).find((s) => s !== undefined);
        if (!stats) return this.failed("error", "It answered, but not with memory figures");
        this.live(stats);
        this.later(this.opts.pollMs);
        void this.readAwake(run);
      },
      (err: unknown) => {
        if (run !== this.run) return;
        this.reading = false;
        // One missed read doesn't take a live key down; a second one (or a stale sample) does.
        const at = this.state.at ?? 0;
        if (this.state.status === "live" && this.runner.now() - at < 2.5 * this.opts.pollMs) return this.later(this.opts.pollMs);
        this.failed(fetchProblem(err), errorText(err));
      },
    );
  }

  protected override end(): void {
    super.end();
    this.run++;
    this.reading = false;
  }

  /** Ask the Mac's keep-awake control for its state (never fails the feed). */
  private async readAwake(run: number): Promise<void> {
    const { host } = parseTarget(this.host);
    try {
      const reply = await this.runner.fetch(host, AWAKE_PORT, this.opts.readTimeoutMs, awakeRequest("status"));
      if (run === this.run) this.noteAwake(parseAwakeReply(reply), true);
    } catch (err) {
      if (run !== this.run) return;
      if (fetchProblem(err) === "not-shared") this.noteAwake(undefined, false);
    }
  }
}

/** What a keep-awake press got: the state the Mac reports now, or why it couldn't. */
export type AwakeResult = { ok: true; awake: boolean } | { ok: false; problem: "not-set-up" | "offline" | "error"; error: string };

/** Every Mac's memory, for the keys. Emits "change" (no arguments) when any Mac's state changed. */
export class Memory extends EventEmitter {
  private readonly feeds = new Map<string, Feed>();
  private readonly runner: MemoryRunner;
  private readonly opts: Required<MemoryOptions>;
  private readonly tokens: { get(host: string): string };

  constructor(runner: MemoryRunner = realRunner, opts: MemoryOptions = {}, tokens: { get(host: string): string } = new AwakeTokens()) {
    super();
    this.runner = runner;
    this.tokens = tokens;
    this.opts = { retryMs: 5000, retryMaxMs: REMOTE_INTERVAL_S * 1000, quietMs: 20_000, readTimeoutMs: 4000, pollMs: REMOTE_INTERVAL_S * 1000, ...opts };
  }

  private feed(host: string): Feed {
    let f = this.feeds.get(host);
    if (!f) {
      f = host ? new RemoteFeed(host, this.runner, this.opts) : new LocalFeed(host, this.runner, this.opts);
      f.on("change", () => this.emit("change"));
      this.feeds.set(host, f);
    }
    return f;
  }

  /** Run feeds for exactly these Macs ("" = this one); the others stop. */
  watch(hosts: Iterable<string>): void {
    const want = new Set(hosts);
    for (const h of want) this.feed(h).setWanted(true);
    for (const [h, f] of this.feeds) if (!want.has(h)) f.setWanted(false);
  }

  state(host: string): MemoryState {
    return this.feeds.get(host)?.state ?? { host, status: "connecting" };
  }

  /** Try again now (a key press). */
  restart(host: string): void {
    this.feeds.get(host)?.restart();
  }

  /** This plugin's keep-awake token for another Mac (what its setup command installs). */
  awakeToken(host: string): string {
    return this.tokens.get(parseTarget(host).host);
  }

  /** Keep another Mac awake (lid closed too) or let it sleep again, through its keep-awake control. */
  async setAwake(host: string, on: boolean): Promise<AwakeResult> {
    const target = parseTarget(host).host;
    const feed = this.feeds.get(host);
    try {
      const reply = await this.runner.fetch(target, AWAKE_PORT, this.opts.readTimeoutMs, awakeRequest(on ? "on" : "off", this.awakeToken(host)));
      const awake = parseAwakeReply(reply);
      if (awake === undefined) return { ok: false, problem: "error", error: "Its keep-awake control didn't say whether it worked" };
      feed?.noteAwake(awake, true);
      return { ok: true, awake };
    } catch (err) {
      const p = fetchProblem(err);
      if (p === "not-shared") feed?.noteAwake(undefined, false);
      return { ok: false, problem: p === "not-shared" ? "not-set-up" : p, error: err instanceof Error ? err.message : String(err) };
    }
  }
}

/** The plugin's memory reader (one for all Memory keys). */
export const memory = new Memory();
