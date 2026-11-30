// Read the Claude desktop app's Code-tab chats from its local session files (read-only).
// Each chat is <appSupport>/claude-code-sessions/<account>/<org>/local_<uuid>.json with fields such as
// title, cliSessionId, cwd, model, effort, sessionSettings.ultracode, permissionMode, lastActivityAt,
// lastFocusedAt, isArchived and postTurnSummary {status_category, status_detail, needs_action}.
// These files are the app's internal state (not a documented API), so every field is optional here and a
// file that doesn't parse is skipped. Only the folder of the account and organization the app is signed in to counts
// (accounts.ts currentChatFolder): the files of an account it was signed in to before stay on disk, but the app
// doesn't list them.

import fs from "node:fs";
import path from "node:path";
import { appAccount, currentChatFolder } from "./accounts.ts";
import { appConfigFile, desktopSessionsDir } from "./paths.ts";

export interface DesktopChat {
  id: string;
  cliSessionId?: string;
  title: string;
  cwd?: string;
  model?: string;
  effort?: string;
  ultracode?: boolean;
  fast?: boolean;
  permissionMode?: string;
  createdAt: number;
  lastActivityAt: number;
  lastFocusedAt: number;
  latestUserFrameAt: number;
  completedTurns: number;
  archived: boolean;
  summary?: { category?: string; detail?: string; needsAction?: string };
  file: string;
  mtimeMs: number;
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);

export function parseDesktopChat(raw: unknown, file: string, mtimeMs: number): DesktopChat | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const d = raw as Record<string, unknown>;
  const id = str(d.sessionId);
  if (!id || !/^local_[\w-]+$/.test(id)) return undefined;
  const settings = (d.sessionSettings ?? {}) as Record<string, unknown>;
  const pts = (d.postTurnSummary ?? undefined) as Record<string, unknown> | undefined;
  const fastRaw = d.fastMode ?? settings.fastMode;
  return {
    id,
    cliSessionId: str(d.cliSessionId),
    title: str(d.title) ?? "New session",
    cwd: str(d.cwd),
    model: str(d.model),
    effort: str(d.effort),
    ultracode: settings.ultracode === true,
    fast: typeof fastRaw === "boolean" ? fastRaw : typeof fastRaw === "object" && fastRaw ? (fastRaw as { state?: unknown }).state === "on" : undefined,
    permissionMode: str(d.permissionMode),
    createdAt: num(d.createdAt),
    lastActivityAt: num(d.lastActivityAt) || num(d.createdAt) || mtimeMs,
    lastFocusedAt: num(d.lastFocusedAt),
    latestUserFrameAt: num(d.latestUserFrameAt),
    completedTurns: num(d.completedTurns),
    archived: d.isArchived === true,
    summary: pts ? { category: str(pts.status_category), detail: str(pts.status_detail), needsAction: str(pts.needs_action) } : undefined,
    file,
    mtimeMs,
  };
}

/** Scans the session files, re-parsing only files whose mtime/size changed. */
export class DesktopStore {
  private cache = new Map<string, { mtimeMs: number; size: number; chat?: DesktopChat }>();
  private root: string;
  private configFile: string;
  private config: { mtimeMs: number; size: number; account?: string } | undefined;

  constructor(root = desktopSessionsDir(), configFile = appConfigFile()) {
    this.root = root;
    this.configFile = configFile;
  }

  /** The account the app is signed in to, re-read only when its config file changed. */
  private account(): string | undefined {
    let st: fs.Stats;
    try {
      st = fs.statSync(this.configFile);
    } catch {
      this.config = undefined;
      return undefined;
    }
    if (this.config?.mtimeMs !== st.mtimeMs || this.config.size !== st.size)
      this.config = { mtimeMs: st.mtimeMs, size: st.size, account: appAccount(this.configFile) };
    return this.config.account;
  }

  private files(): string[] {
    const out: string[] = [];
    const walk = (dir: string, depth: number) => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const p = path.join(dir, e.name);
        if (e.isDirectory() && depth < 3) walk(p, depth + 1);
        else if (e.isFile() && /^local_[\w-]+\.json$/.test(e.name)) out.push(p);
      }
    };
    walk(this.root, 0);
    return out;
  }

  /** "<account>/<organization>" of the chats the last read() returned (the app keeps its sidebar settings per scope). */
  scope: string | undefined;

  /** The non-archived chats of the app's current account and organization, newest activity first. */
  read(): DesktopChat[] {
    const seen = new Set<string>();
    const files: Array<{ file: string; st: fs.Stats; account: string; org: string; mtimeMs: number }> = [];
    for (const file of this.files()) {
      seen.add(file);
      try {
        const st = fs.statSync(file);
        const dir = path.dirname(file);
        files.push({ file, st, account: path.basename(path.dirname(dir)), org: path.basename(dir), mtimeMs: st.mtimeMs });
      } catch {
        // gone meanwhile
      }
    }
    const current = currentChatFolder(files, this.account());
    this.scope = current ? `${current.account}/${current.org}` : undefined;
    const chats: DesktopChat[] = [];
    for (const { file, st, account, org } of files) {
      if (account !== current?.account || org !== current.org) continue;
      const c = this.cache.get(file);
      let chat = c?.chat;
      if (!c || c.mtimeMs !== st.mtimeMs || c.size !== st.size) {
        try {
          chat = parseDesktopChat(JSON.parse(fs.readFileSync(file, "utf8")), file, st.mtimeMs);
        } catch {
          chat = c?.chat; // partial write: keep the last good parse
        }
        this.cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, chat });
      }
      if (chat && !chat.archived) chats.push(chat);
    }
    for (const k of [...this.cache.keys()]) if (!seen.has(k)) this.cache.delete(k);
    return chats.sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  }

  /** Re-read one chat right now (used to confirm a change landed). */
  readOne(id: string): DesktopChat | undefined {
    for (const file of this.files()) {
      if (!file.endsWith(`${id}.json`)) continue;
      try {
        const st = fs.statSync(file);
        return parseDesktopChat(JSON.parse(fs.readFileSync(file, "utf8")), file, st.mtimeMs);
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
}
