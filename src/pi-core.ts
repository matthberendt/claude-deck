// Property Inspector data, without Stream Deck: what the PI pages (ui/*.html + ui/pi.js) are sent.
// src/pi.ts wires these to the SDK; tests drive them with plain snapshots.
//
// PI → plugin (sendToPlugin payloads):
//   { event: "getChats" | "getSkills" | "getModels" | "getModelSlots" | "getFolders", isRefresh? }   sdpi datasources
//   { event: "getStatus" }
// plugin → PI (sendToPropertyInspector payloads):
//   { event: <same>, items: Array<DataItem | DataGroup> }   (the sdpi datasource reply; extra fields are ignored by sdpi)
//   { event: "status", ... }                              (PiStatus below)

import type { StampedResult } from "./actions/core.ts";
import { NO_MODEL } from "./actions/settings.ts";
import type { Skill } from "./claude/extras.ts";
import { asOf, clockTime, type PlanSample } from "./claude/usage.ts";
import { loginCommand, oneLine } from "./claude/usage-cli.ts";
import type { LiveUsageState } from "./claude/usage-live.ts";
import { icon } from "./render/icons.ts";
import { STATUS_STYLE } from "./render/keys.ts";
import { dataUri, relTime, svg } from "./render/kit.ts";
import type { KeepAwakeState } from "./system/keep-awake.ts";
import { AWAKE_LOAD_COMMAND, awakeSetupCommand } from "./system/awake-remote.ts";
import { type MemoryState, parseTarget, sharerSetupCommand } from "./system/memory.ts";
import type { Chat, ChatStatus, ModelInfo, Snapshot } from "./types.ts";

export const PI_EVENTS = ["getChats", "getSkills", "getModels", "getModelSlots", "getFolders", "getStatus"] as const;
export type PiEvent = (typeof PI_EVENTS)[number];

/** sdpi-components datasource item / group. */
export interface DataItem {
  value: string;
  label?: string;
  disabled?: boolean;
}
export interface DataGroup {
  label?: string;
  children: DataItem[];
}

/** The exact fix for missing Accessibility permission (shown on every page while it's missing). */
export const ACCESS_FIX = "System Settings → Privacy & Security → Accessibility → enable Elgato Stream Deck";

/** Status words, as the ChatGPT & Codex plugin names them. */
export const STATUS_LABEL: Record<ChatStatus, string> = {
  working: "Working",
  waiting: "Waiting for input",
  done: "Ready",
  idle: "Idle",
};

/** Positions an Activity key can pin (same range as the PI's Position select). */
export const MAX_POSITION = 12;

/** A PI message the plugin answers; undefined for anything else. */
export function piRequest(payload: unknown): { event: PiEvent; isRefresh: boolean } | undefined {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return undefined;
  const p = payload as { event?: unknown; isRefresh?: unknown };
  if (typeof p.event !== "string" || !(PI_EVENTS as readonly string[]).includes(p.event)) return undefined;
  return { event: p.event as PiEvent, isRefresh: p.isRefresh === true };
}

// ── Live usage (Usage page) ─────────────────────────────────────────────────────────────────────────────

/** The Usage page's live-usage line: a dot (good / bad / neutral), one line, and an optional grey detail. */
export interface LiveUsageLine {
  tone: "good" | "bad" | "idle";
  text: string;
  detail?: string;
  /** Signed out / signed in to another account: the Terminal command that signs Claude Code in (the page shows it with
   *  a Copy button). */
  loginCommand?: string;
}

export interface LiveUsageInput {
  state: LiveUsageState;
  /** A Usage key / dial / infobar shows a plan view (live usage polls only then). */
  watching: boolean;
  /** Time of the Claude app's own latest sample (plan-usage-history.json). */
  appSampleAt?: number;
  /** The Claude Code CLI the plugin found (src/claude/paths.ts findClaudeCli), when the state names none. */
  cli?: string;
  now: number;
}

const PLAN_VIEWS = "Weekly, 5-hour or Auto";

/**
 * Which numbers the keys show while live usage can't update them: the newer of the last live answer (kept through
 * errors) and the Claude app's own sample — the one computeUsage picks. undefined when there are none.
 */
function keysShow(sample: PlanSample | undefined, appSampleAt: number | undefined, now: number): string | undefined {
  if (sample && (appSampleAt === undefined || sample.at >= appSampleAt)) return `Keys show the last live numbers (${asOf(sample.at, now)})`;
  if (appSampleAt !== undefined) return `Keys show the Claude app's saved numbers (${asOf(appSampleAt, now)})`;
  return undefined;
}

/** What the Usage page says about live usage (status line of its "Live usage" section). */
export function liveUsageLine({ state: s, watching, appSampleAt, cli, now }: LiveUsageInput): LiveUsageLine {
  const keys = keysShow(s.sample, appSampleAt, now);
  const out = (tone: LiveUsageLine["tone"], text: string, detail?: string): LiveUsageLine => ({ tone, text, ...(detail ? { detail } : {}) });
  const join = (...parts: Array<string | undefined>): string | undefined => parts.filter(Boolean).join(" · ") || undefined;
  switch (s.status) {
    case "idle":
      return watching ? out("idle", "Starting Claude Code…") : out("idle", "Paused", `Starts when a Usage key shows ${PLAN_VIEWS}.`);
    case "starting":
      return out("idle", "Asking Claude Code…");
    case "live": {
      // Not watched: polling paused (and the process ends), so the last update may be hours old — no green dot.
      const at = clockTime(s.sample?.at ?? s.checkedAt ?? now);
      return watching ? out("good", `Live · updated ${at}`, `Every minute while a Usage key shows ${PLAN_VIEWS}.`) : out("idle", `Paused · last update ${at}`, `Starts again when a Usage key shows ${PLAN_VIEWS}.`);
    }
    case "signed-out":
      return { ...out("bad", "Sign in once: run this in Terminal", keys ? `${keys} meanwhile.` : undefined), loginCommand: loginCommand(s.cli ?? cli) };
    case "wrong-account":
      return {
        ...out("bad", "Sign in with the Claude app's account: run this in Terminal", join(s.message && oneLine(s.message.split(" — ")[0] ?? "", 160), keys && `${keys} meanwhile.`)),
        loginCommand: loginCommand(s.cli ?? cli),
      };
    case "no-answer":
      return out("bad", "Claude Code didn't answer — retrying", join(s.message, s.retryAt !== undefined ? `next try ${clockTime(s.retryAt)}` : undefined, keys && `${keys} until it answers.`));
    case "no-cli":
      return out("bad", "Claude Code isn't installed in the Claude app yet", join("Open the Code tab in the Claude app once.", keys && `${keys} meanwhile.`));
    case "error":
      return out("bad", oneLine(s.message ?? "", 120) || "Claude Code's answer had no usage numbers", join("Retrying every minute.", keys && `${keys} meanwhile.`));
    case "blocked":
      return out(
        "bad",
        "Live usage stopped: other sessions could reach Claude Code",
        join(s.message, "It starts again when the Claude app updates Claude Code.", keys && `${keys} meanwhile.`),
      );
  }
}

// ── Status icons (the keys' own icons, in their status colours) ────────────────────────────────────────────

const iconCache = new Map<ChatStatus, string>();

/** 24 × 24 data: URI of the status icon an Activity key shows (speech bubble / check / clock). */
export function statusIcon(status: ChatStatus): string {
  let uri = iconCache.get(status);
  if (!uri) {
    const st = STATUS_STYLE[status] ?? STATUS_STYLE.idle;
    uri = dataUri(svg(24, 24, icon(st.icon, { x: 1, y: 1, size: 22, color: st.color, strokeWidth: 2.2 })));
    iconCache.set(status, uri);
  }
  return uri;
}

// ── Datasources ─────────────────────────────────────────────────────────────────────────────────────────

export interface ChatItem extends DataItem {
  value: string;
  label: string;
  /** 1-based position (1 = most recent chat), the number an Activity key pins. */
  position: number;
  title: string;
  status: ChatStatus;
  statusLabel: string;
  /** "2m" (as on the key), or "" when the key shows the diff instead. */
  time: string;
  diff?: { added: number; removed: number };
  /** Open in the Claude app (the chat every other key acts on). */
  selected: boolean;
  /** Tile and icon colours of the key. */
  tile: string;
  color: string;
  icon: string;
}

/** The chats Activity keys follow, newest first, as the keys draw them (getChats). */
export function chatItems(snap: Snapshot, now: number, limit = MAX_POSITION): ChatItem[] {
  return snap.chats.slice(0, limit).map((c, i) => {
    const st = STATUS_STYLE[c.status] ?? STATUS_STYLE.idle;
    const diff = c.status === "done" && c.diff && (c.diff.added > 0 || c.diff.removed > 0) ? { added: c.diff.added, removed: c.diff.removed } : undefined;
    const position = i + 1;
    return {
      value: String(position),
      label: `${position}. ${c.title} — ${STATUS_LABEL[c.status] ?? c.status}`,
      position,
      title: c.title,
      status: c.status,
      statusLabel: STATUS_LABEL[c.status] ?? c.status,
      time: diff ? "" : relTime(now - (c.lastActivityAt || now)),
      ...(diff ? { diff } : {}),
      selected: !!snap.selected && snap.selected.id === c.id,
      tile: st.tile,
      color: st.color,
      icon: statusIcon(c.status),
    };
  });
}

const SKILL_GROUPS: Array<{ source: Skill["source"]; label: string }> = [
  { source: "project", label: "This chat's folder" },
  { source: "user", label: "Your skills" },
  { source: "built-in", label: "Built-in" },
];

/** Skills grouped by where they come from (getSkills). Values are names without "/". */
export function skillItems(skills: Skill[]): DataGroup[] {
  const out: DataGroup[] = [];
  for (const g of SKILL_GROUPS) {
    const children = skills
      .filter((s) => s.source === g.source)
      .map((s) => ({ value: s.name, label: s.label && s.label.toLowerCase() !== s.name.toLowerCase() ? `${s.label} (/${s.name})` : `/${s.name}` }));
    if (children.length) out.push({ label: g.label, children });
  }
  return out;
}

/** Models in the order of the app's model menu (getModels). */
export function modelItems(models: ModelInfo[]): DataItem[] {
  return models.map((m) => ({ value: m.id, label: m.name }));
}

/** A Model key slot's choices: "— none —" (an empty slot), then the app's models (getModelSlots). */
export function modelSlotItems(models: ModelInfo[]): DataItem[] {
  return [{ value: NO_MODEL, label: "— none —" }, ...modelItems(models)];
}

/** "/Users/me/code/app" → "~/code/app". */
export function shortPath(p: string, home: string): string {
  if (home && (p === home || p.startsWith(home.endsWith("/") ? home : `${home}/`))) return `~${p.slice(home.replace(/\/+$/, "").length)}`;
  return p;
}

/** Folders of recent chats, most recent first, without duplicates (getFolders). */
export function folderItems(chats: Chat[], home: string, limit = 15): DataItem[] {
  const seen = new Set<string>();
  const out: DataItem[] = [];
  for (const c of [...chats].sort((a, b) => b.lastActivityAt - a.lastActivityAt)) {
    const cwd = c.cwd?.trim();
    if (!cwd || seen.has(cwd)) continue;
    seen.add(cwd);
    out.push({ value: cwd, label: shortPath(cwd, home) });
    if (out.length >= limit) break;
  }
  return out.length ? out : [{ value: "", label: "No recent folders", disabled: true }];
}

// ── Status box ──────────────────────────────────────────────────────────────────────────────────────────

export interface PiStatus {
  event: "status";
  /** Catalog id of the action this PI belongs to. */
  action: string;
  controller?: string;
  app: { installed: boolean; running: boolean };
  /** macOS Accessibility for Stream Deck. */
  access: "granted" | "missing" | "unknown";
  /** This action types into the Claude app (so it needs Accessibility). */
  needsAccess: boolean;
  accessFix: string;
  /** The selected chat: the one every chat key acts on. */
  chat: { title: string; status: ChatStatus; statusLabel: string; detail?: string; icon: string } | null;
  /** The key's last result. */
  result: { ok: boolean; message: string; at: number } | null;
  /** Activity keys: the position this key follows (auto = key order). */
  follow?: { position: number; auto: boolean };
  /** Live-status problem worth knowing (e.g. `claude agents` failed). */
  note?: string;
  /** Keep Awake pages: KeepingYouAwake's state (the page shows it instead of the Claude rows). */
  keepAwake?: { installed: boolean; running: boolean; active: boolean; until?: number; pending?: boolean; error?: string };
  /** Usage pages: the live-usage status line. */
  liveUsage?: LiveUsageLine;
  /** Memory pages: the key's host and how reading it goes (the page shows it instead of the Claude rows). */
  memory?: MemoryLine;
}

/** The Memory page's status row. */
export interface MemoryLine {
  /** "" = this Mac; undefined = the setting isn't a valid network name. */
  host?: string;
  status: MemoryState["status"] | "invalid";
  /** "11.5 of 16 GB used (72 %)", why it failed, … */
  text: string;
  detail?: string;
  /** For "not-shared": what to run once on that Mac so it shares its memory. */
  fixCommand?: string;
  /** Another Mac: keeping it awake (the key's press). */
  awake?: { on?: boolean; text: string; detail?: string; fixCommand?: string };
}

export interface StatusInput {
  actionId: string;
  snap: Snapshot;
  needsAccess: boolean;
  result?: StampedResult;
  controller?: string;
  follow?: { position: number; auto: boolean };
  /** KeepingYouAwake's state: only a Keep Awake page gets it (other pages ignore it). */
  keepAwake?: KeepAwakeState;
  /** Live usage: only a Usage page gets it. */
  liveUsage?: LiveUsageInput;
  /** Memory: only a Memory page gets it (host undefined = not a valid network name; token = this plugin's keep-awake
   *  token for that Mac). This Mac's key keeps it awake with KeepingYouAwake: `keepAwake` above. */
  memory?: { host: string | undefined; state?: MemoryState; token?: string };
}

export function statusPayload(i: StatusInput): PiStatus {
  const s = i.snap.selected;
  const out: PiStatus = {
    event: "status",
    action: i.actionId,
    app: { installed: i.snap.app.installed !== false, running: !!i.snap.app.running },
    access: i.snap.accessibility === true ? "granted" : i.snap.accessibility === false ? "missing" : "unknown",
    needsAccess: i.needsAccess,
    accessFix: ACCESS_FIX,
    chat: s
      ? {
          title: s.title,
          status: s.status,
          statusLabel: STATUS_LABEL[s.status] ?? s.status,
          ...(s.detail ? { detail: s.detail } : {}),
          icon: statusIcon(s.status),
        }
      : null,
    result: i.result ? { ok: i.result.ok, message: i.result.message, at: i.result.at } : null,
  };
  if (i.controller) out.controller = i.controller;
  if (i.follow) out.follow = { position: i.follow.position, auto: i.follow.auto };
  if (i.snap.error) out.note = i.snap.error;
  if (i.keepAwake && i.actionId === "keep-awake") {
    const k = i.keepAwake;
    out.keepAwake = { installed: k.installed, running: k.running, active: k.active };
    if (k.active && k.until !== undefined) out.keepAwake.until = k.until;
    if (k.pending) out.keepAwake.pending = true;
    if (k.error) out.keepAwake.error = k.error;
  }
  if (i.liveUsage && i.actionId === "usage") out.liveUsage = liveUsageLine(i.liveUsage);
  if (i.memory && i.actionId === "memory") out.memory = memoryLine(i.memory.host, i.memory.state, i.memory.token, i.keepAwake);
  return out;
}

const GiB = 1024 ** 3;
const gib = (b: number) => (Math.round((b / GiB) * 10) / 10).toString();

/** The Memory page's keep-awake row for another Mac. */
export function awakeLine(host: string, state: MemoryState | undefined, token: string | undefined): NonNullable<MemoryLine["awake"]> {
  const setup = token ? awakeSetupCommand(token) : undefined;
  const fix = setup ? { fixCommand: setup } : {};
  if (state?.awakeReady === false)
    return {
      text: "Not set up on that Mac yet",
      detail: `Run this once in Terminal there: it asks for that Mac's password and adds a small root service that can switch sleep off and on (pmset disablesleep) — only for this deck's token. Then press the key. (Ran it before and it said "Sorry, try again"? Then only this is missing: ${AWAKE_LOAD_COMMAND})`,
      ...fix,
    };
  if (state?.awake === true) return { on: true, text: "On — it won't sleep, lid closed too", detail: "Press the key to let it sleep again. Mind the heat with the lid closed in a bag." };
  if (state?.awake === false) return { on: false, text: "Off — it sleeps as usual", detail: "Press the key to keep it awake, lid closed too." };
  return { text: `Unknown until ${host} answers`, detail: "Set up once on that Mac with the command below (it asks for that Mac's password).", ...fix };
}

/** The Memory page's status row for a Mac and its feed's state. */
export function memoryLine(host: string | undefined, state: MemoryState | undefined, token?: string, kya?: KeepAwakeState): MemoryLine {
  const line = memoryRow(host, state);
  if (host) line.awake = awakeLine(host, state, token);
  else if (host === "" && kya) line.awake = localAwakeLine(kya);
  return line;
}

/** This Mac's keep-awake row: KeepingYouAwake (what the key's press switches). */
export function localAwakeLine(k: KeepAwakeState): NonNullable<MemoryLine["awake"]> {
  if (!k.installed) return { text: "KeepingYouAwake isn't installed", detail: "Get it from keepingyouawake.app (or Homebrew); the key switches it on and off." };
  if (k.active) return { on: true, text: "On — KeepingYouAwake keeps this Mac awake", detail: "Press the key to turn it off. (Closing the lid still puts this Mac to sleep.)" };
  return { on: false, text: "Off", detail: "Press the key to keep this Mac awake with KeepingYouAwake." };
}

function memoryRow(host: string | undefined, state: MemoryState | undefined): MemoryLine {
  if (host === undefined) return { status: "invalid", text: "Not a network name", detail: "Use the other Mac's name or address, e.g. MacBook-Pro-M4.local — or leave it empty for this Mac." };
  const s = state ?? { host, status: "connecting" as const };
  switch (s.status) {
    case "live": {
      const st = s.stats!;
      const pct = st.total > 0 ? Math.round((st.used / st.total) * 100) : 0;
      return {
        host,
        status: "live",
        text: `${gib(st.used)} of ${gib(st.total)} GB used (${pct} %)`,
        detail: `App ${gib(st.app)} · Wired ${gib(st.wired)} · Compressed ${gib(st.compressed)} · Swap ${gib(st.swapUsed)} GB · pressure ${st.pressure}${st.chip ? ` · ${st.chip}` : ""}`,
      };
    }
    case "connecting":
      return { host, status: "connecting", text: host ? `Connecting to ${host}…` : "Reading…" };
    case "not-shared":
      return {
        host,
        status: "not-shared",
        text: `${host} doesn't share its memory yet`,
        detail: "Run this once in Terminal on that Mac (as the user logged in there). It adds a LaunchAgent that answers with the memory figures only — nothing logs in to it. Then press the key.",
        fixCommand: sharerSetupCommand(parseTarget(host).port),
      };
    case "offline":
      return {
        host,
        status: "offline",
        text: `Can't reach ${host}`,
        detail: `${s.error ? `${s.error}. ` : ""}Is it awake and on this network? Retrying.`,
      };
    default:
      return { host, status: "error", text: host ? `Couldn't read memory on ${host}` : "Couldn't read memory on this Mac", ...(s.error ? { detail: s.error } : {}) };
  }
}

