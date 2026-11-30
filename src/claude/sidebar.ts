// The Code tab sidebar's order, rebuilt from the app's own settings, read-only: claude_desktop_config.json →
// preferences.epitaxyPrefs, kept per "<account>/<organization>" (the chat folder the app lists, accounts.ts):
//   dframe-code-sections[scope].sections  [{ id, kind: pinned | routines | manual | sessions, order, sortBy: recency |
//                                          created | alpha, ascending, collapsed, shown (older apps: hidden) }]
//   dframe-group-scopes[scope]            { groups: [{ id, name }], assignments: { "code:<chat id>": group id } }
//   starred-local-code-sessions           [chat id] — pinned chats (listed under Pinned, wherever they are filed)
// Measured from the app's UI code (2026-10-10): sections in `order`, each sorted by its sortBy — "recency" (the menu's
// "Last activity") = the chat's lastActivityAt, "created" = createdAt — newest first unless `ascending`; "alpha" =
// title, A → Z (Z → A when ascending: a guess, nobody here uses it). A manual section holds the chats assigned to
// its group, Sessions the rest; Routines holds no Code chats; a collapsed or hidden section shows none of its chats.
// The list re-sorts live: opening a chat can bump its lastActivityAt (the app restarts / re-attaches its process) and
// move it to the top of its section — Switch Chat keeps a stepping order steady for that (actions/chat-nav.ts).
// No settings for the scope (older app, other account) = one section, most recent first.

import fs from "node:fs";
import path from "node:path";
import { appSupportDir } from "./paths.ts";

export type SidebarSortBy = "recency" | "created" | "alpha";
export type SidebarKind = "pinned" | "routines" | "manual" | "sessions";

export interface SidebarSection {
  id: string;
  kind: SidebarKind;
  name: string;
  order: number;
  sortBy: SidebarSortBy;
  ascending: boolean;
  /** Collapsed or hidden: none of its chats is on screen. */
  visible: boolean;
}

export interface SidebarConfig {
  sections: SidebarSection[];
  /** Chat id → custom group id. */
  groupOf: Map<string, string>;
  pinned: Set<string>;
}

/** What the sidebar needs of a chat. */
export interface SidebarChat {
  id: string;
  title: string;
  lastActivityAt: number;
  createdAt?: number;
}

export const sidebarConfigFile = (): string => path.join(appSupportDir(), "claude_desktop_config.json");

const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
const KINDS: readonly SidebarKind[] = ["pinned", "routines", "manual", "sessions"];
const SORTS: readonly SidebarSortBy[] = ["recency", "created", "alpha"];

/** The sidebar settings for one scope ("<account>/<organization>") out of the parsed config file; undefined when the
 *  app has none for it. */
export function readSidebarConfig(config: unknown, scope: string): SidebarConfig | undefined {
  const prefs = obj(obj(obj(config)?.preferences)?.epitaxyPrefs);
  const list = obj(obj(prefs?.["dframe-code-sections"])?.[scope])?.sections;
  if (!Array.isArray(list)) return undefined;
  const sections: SidebarSection[] = [];
  for (const raw of list) {
    const s = obj(raw);
    if (!s || typeof s.id !== "string" || !KINDS.includes(s.kind as SidebarKind)) continue;
    sections.push({
      id: s.id,
      kind: s.kind as SidebarKind,
      name: typeof s.name === "string" ? s.name : "",
      order: typeof s.order === "number" ? s.order : sections.length,
      sortBy: SORTS.includes(s.sortBy as SidebarSortBy) ? (s.sortBy as SidebarSortBy) : "recency",
      ascending: s.ascending === true,
      visible: s.collapsed !== true && s.shown !== false && s.hidden !== true,
    });
  }
  if (!sections.some((s) => s.kind === "sessions")) return undefined; // the app always has one: this isn't its format
  sections.sort((a, b) => a.order - b.order);
  const groupOf = new Map<string, string>();
  const assignments = obj(obj(obj(prefs?.["dframe-group-scopes"])?.[scope])?.assignments);
  for (const [k, v] of Object.entries(assignments ?? {})) if (k.startsWith("code:") && typeof v === "string") groupOf.set(k.slice(5), v);
  const starred = prefs?.["starred-local-code-sessions"];
  const pinned = new Set(Array.isArray(starred) ? starred.filter((x): x is string => typeof x === "string") : []);
  return { sections, groupOf, pinned };
}

function compare(sortBy: SidebarSortBy, ascending: boolean): (a: SidebarChat, b: SidebarChat) => number {
  const time = (c: SidebarChat) => (sortBy === "created" ? (c.createdAt ?? c.lastActivityAt) : c.lastActivityAt);
  return (a, b) => {
    let d: number;
    if (sortBy === "alpha") d = a.title.localeCompare(b.title, undefined, { sensitivity: "base", numeric: true });
    else d = time(b) - time(a); // newest first
    if (ascending) d = -d;
    return d || a.id.localeCompare(b.id);
  };
}

/** The chats in sidebar order, top to bottom, leaving out those in collapsed / hidden sections. */
export function sidebarOrder<C extends SidebarChat>(chats: readonly C[], cfg: SidebarConfig | undefined): C[] {
  if (!cfg) return [...chats].sort(compare("recency", false));
  const manual = new Set(cfg.sections.filter((s) => s.kind === "manual").map((s) => s.id));
  const pinnedShown = cfg.sections.some((s) => s.kind === "pinned");
  const sectionOf = (c: C): string => {
    if (pinnedShown && cfg.pinned.has(c.id)) return "pinned";
    const g = cfg.groupOf.get(c.id);
    return g !== undefined && manual.has(g) ? g : "sessions";
  };
  const bySection = new Map<string, C[]>();
  for (const c of chats) {
    const s = sectionOf(c);
    const list = bySection.get(s) ?? [];
    list.push(c);
    bySection.set(s, list);
  }
  const out: C[] = [];
  for (const s of cfg.sections) {
    if (!s.visible || s.kind === "routines") continue;
    const key = s.kind === "manual" ? s.id : s.kind;
    out.push(...(bySection.get(key) ?? []).sort(compare(s.sortBy, s.ascending)));
  }
  return out;
}

/** Reads the app's config file again only when it changed. */
export class SidebarSettings {
  private cache: { mtimeMs: number; size: number; config: unknown } | undefined;
  private readonly file: string;

  constructor(file = sidebarConfigFile()) {
    this.file = file;
  }

  /** The settings for a scope ("<account>/<organization>"); undefined when there are none (or the file can't be read). */
  read(scope: string | undefined): SidebarConfig | undefined {
    if (!scope) return undefined;
    try {
      const st = fs.statSync(this.file);
      if (!this.cache || this.cache.mtimeMs !== st.mtimeMs || this.cache.size !== st.size) {
        this.cache = { mtimeMs: st.mtimeMs, size: st.size, config: JSON.parse(fs.readFileSync(this.file, "utf8")) };
      }
      return readSidebarConfig(this.cache.config, scope);
    } catch {
      return this.cache ? readSidebarConfig(this.cache.config, scope) : undefined; // a half-written file: the last good one
    }
  }
}
