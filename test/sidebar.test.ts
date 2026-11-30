// The Code tab sidebar's order from the app's settings (claude_desktop_config.json, shape as on this Mac 2026-10-10):
// sections in order, pinned / grouped / other chats, each section's sort, collapsed and hidden sections.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { readSidebarConfig, SidebarSettings, sidebarOrder, type SidebarChat } from "../src/claude/sidebar.ts";

const SCOPE = "05c58c0c-d914-4331-a91b-75dba8058c8c/ef8aace2-d5d0-433f-98dd-5ddaa3aad60a";
const M4 = "cg-65eb0297-3aaf-4832-96e1-b93cafcbe04d";
const M5 = "cg-b0affad4-e89e-4f64-941f-88fc85f2b36f";

const section = (id: string, kind: string, order: number, over: Record<string, unknown> = {}) => ({
  id,
  kind,
  name: kind === "manual" ? id : "",
  order,
  sortBy: "recency",
  ascending: false,
  show: { metadata: true, emptyGroups: false },
  collapsed: false,
  shown: true,
  ...over,
});

function config(over: { sections?: unknown[]; assignments?: Record<string, string>; starred?: string[] } = {}) {
  return {
    preferences: {
      sidebarMode: "epitaxy",
      epitaxyPrefs: {
        "starred-local-code-sessions": over.starred ?? [],
        "dframe-group-scopes": { [SCOPE]: { groups: [{ id: M4, name: "M4" }, { id: M5, name: "M5" }], assignments: over.assignments ?? {} } },
        "dframe-code-sections": {
          "other-account/other-org": { sections: [section("sessions", "sessions", 0)] },
          [SCOPE]: {
            sections: over.sections ?? [
              section("pinned", "pinned", 0),
              section("routines", "routines", 1, { collapsed: true, shown: false }),
              section(M4, "manual", 2, { members: [], groupBy: "none" }),
              section(M5, "manual", 3, { members: [], groupBy: "none" }),
              section("sessions", "sessions", 4, { groupBy: "none" }),
            ],
          },
        },
      },
    },
  };
}

const chat = (id: string, lastActivityAt: number, over: Partial<SidebarChat> = {}): SidebarChat => ({ id, title: id, lastActivityAt, ...over });
const ids = (list: SidebarChat[]) => list.map((c) => c.id);

// a4 / b4 in M4, a5 in M5, x / y ungrouped. Newest activity: y > a5 > x > b4 > a4.
const CHATS = [chat("a4", 1), chat("b4", 2), chat("a5", 4), chat("x", 3), chat("y", 5)];
const ASSIGN = { "code:a4": M4, "code:b4": M4, "code:a5": M5 };

describe("sidebarOrder", () => {
  it("lists section by section — groups in their order, then the other chats — each by last activity", () => {
    const cfg = readSidebarConfig(config({ assignments: ASSIGN }), SCOPE);
    assert.deepEqual(ids(sidebarOrder(CHATS, cfg)), ["b4", "a4", "a5", "y", "x"]);
  });

  it("puts pinned chats first, wherever they are filed", () => {
    const cfg = readSidebarConfig(config({ assignments: ASSIGN, starred: ["a5", "x"] }), SCOPE);
    assert.deepEqual(ids(sidebarOrder(CHATS, cfg)), ["a5", "x", "b4", "a4", "y"]);
  });

  it("follows the section order the user set (M5 above M4)", () => {
    const sections = [section("pinned", "pinned", 0), section(M5, "manual", 1), section(M4, "manual", 2), section("sessions", "sessions", 3)];
    const cfg = readSidebarConfig(config({ assignments: ASSIGN, sections }), SCOPE);
    assert.deepEqual(ids(sidebarOrder(CHATS, cfg)), ["a5", "b4", "a4", "y", "x"]);
  });

  it("leaves out collapsed and hidden sections", () => {
    const collapsed = [section(M4, "manual", 0, { collapsed: true }), section(M5, "manual", 1), section("sessions", "sessions", 2, { hidden: true })];
    const cfg = readSidebarConfig(config({ assignments: ASSIGN, sections: collapsed }), SCOPE);
    assert.deepEqual(ids(sidebarOrder(CHATS, cfg)), ["a5"]);
  });

  it("sorts each section its own way: created, alpha, ascending", () => {
    const sections = [section(M4, "manual", 0, { sortBy: "created" }), section("sessions", "sessions", 1, { sortBy: "alpha" })];
    const cfg = readSidebarConfig(config({ assignments: { "code:a4": M4, "code:b4": M4 }, sections }), SCOPE);
    const list = [chat("a4", 9, { createdAt: 5 }), chat("b4", 10, { createdAt: 1 }), chat("x", 1, { title: "beta" }), chat("y", 2, { title: "Alpha" })];
    assert.deepEqual(ids(sidebarOrder(list, cfg)), ["a4", "b4", "y", "x"]);
    const asc = readSidebarConfig(config({ sections: [section("sessions", "sessions", 0, { ascending: true })] }), SCOPE);
    assert.deepEqual(ids(sidebarOrder(CHATS, asc)), ["a4", "b4", "x", "a5", "y"]);
  });

  it("a chat filed under a group that has no section goes with the other chats", () => {
    const cfg = readSidebarConfig(config({ assignments: { "code:x": "cg-gone" } }), SCOPE);
    assert.deepEqual(ids(sidebarOrder([chat("x", 1), chat("y", 2)], cfg)), ["y", "x"]);
  });

  it("without settings for the scope: one list, most recent first", () => {
    assert.equal(readSidebarConfig(config(), "nobody/none"), undefined);
    assert.equal(readSidebarConfig({}, SCOPE), undefined);
    assert.equal(readSidebarConfig({ preferences: { epitaxyPrefs: { "dframe-code-sections": { [SCOPE]: { sections: [section("pinned", "pinned", 0)] } } } } }, SCOPE), undefined, "no Sessions section: not the app's format");
    assert.deepEqual(ids(sidebarOrder(CHATS, undefined)), ["y", "a5", "x", "b4", "a4"]);
  });
});

describe("SidebarSettings", () => {
  it("reads the file again only when it changed, and keeps the last good one through a half-written file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-sidebar-"));
    const file = path.join(dir, "claude_desktop_config.json");
    try {
      fs.writeFileSync(file, JSON.stringify(config({ assignments: ASSIGN })));
      const s = new SidebarSettings(file);
      assert.equal(s.read(SCOPE)?.groupOf.get("a5"), M5);
      fs.writeFileSync(file, "{ half");
      assert.equal(s.read(SCOPE)?.groupOf.get("a5"), M5);
      assert.equal(s.read(undefined), undefined);
      assert.equal(new SidebarSettings(path.join(dir, "missing.json")).read(SCOPE), undefined);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
