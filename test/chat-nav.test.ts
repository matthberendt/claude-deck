// Switch Chat: which chat ↑ / ↓ goes to, the direction setting, the key image, and how quick presses open chats.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { latestOnly, navState, neighborChat } from "../src/actions/logic.ts";
import { chatNavDirection } from "../src/actions/settings.ts";
import { chatNavKey } from "../src/render/keys.ts";
import { C } from "../src/render/kit.ts";
import type { Chat } from "../src/types.ts";

const chat = (id: string, over: Partial<Chat> = {}): Chat => ({ id, title: `Chat ${id}`, status: "idle", lastActivityAt: 0, lastFocusedAt: 0, live: false, ...over });
const CHATS = [chat("a"), chat("b"), chat("c")]; // top to bottom

describe("neighborChat", () => {
  it("↑ goes to the chat above, ↓ to the one below", () => {
    assert.equal(neighborChat(CHATS, "b", "up")?.id, "a");
    assert.equal(neighborChat(CHATS, "b", "down")?.id, "c");
  });

  it("stops at the ends (no wrap)", () => {
    assert.equal(neighborChat(CHATS, "a", "up"), undefined);
    assert.equal(neighborChat(CHATS, "c", "down"), undefined);
  });

  it("without a selected (or listed) chat both go to the top one", () => {
    assert.equal(neighborChat(CHATS, undefined, "down")?.id, "a");
    assert.equal(neighborChat(CHATS, "gone", "up")?.id, "a");
    assert.equal(neighborChat([], undefined, "down"), undefined);
  });

  it("direction defaults to down", () => {
    assert.equal(chatNavDirection(undefined), "down");
    assert.equal(chatNavDirection({ direction: "up" }), "up");
    assert.equal(chatNavDirection({ direction: "left" as never }), "down");
  });
});

describe("navState", () => {
  const NOW = 1_000_000;
  // Hub order (newest first) differs from the sidebar's (groups).
  const chats = [chat("a"), chat("b"), chat("c"), chat("d")];
  const sidebar = ["c", "a", "d", "b"];

  it("steps in the sidebar's order from the selected chat", () => {
    const { order, at } = navState(chats, sidebar, "a", undefined, NOW);
    assert.deepEqual(order.map((c) => c.id), sidebar);
    assert.equal(neighborChat(order, at, "down")?.id, "d");
    assert.equal(neighborChat(order, at, "up")?.id, "c");
  });

  it("holds the order while stepping, even when opening a chat moved it to the top", () => {
    const hold = { order: ["c", "a", "d", "b"], at: "d", until: NOW + 30_000 };
    const moved = ["d", "c", "a", "b"]; // d's activity was bumped when it opened
    const { order, at } = navState(chats, moved, "d", hold, NOW);
    assert.equal(neighborChat(order, at, "down")?.id, "b");
    assert.equal(neighborChat(order, at, "up")?.id, "a", "↑ goes back to where we came from");
  });

  it("drops the hold once it ran out or another chat is open in the app", () => {
    const hold = { order: ["c", "a", "d", "b"], at: "d", until: NOW + 30_000 };
    assert.deepEqual(navState(chats, ["d", "c", "a", "b"], "d", hold, NOW + 30_001).order.map((c) => c.id), ["d", "c", "a", "b"]);
    assert.equal(navState(chats, sidebar, "b", hold, NOW).at, "b");
  });

  it("keeps up with chats that went away and falls back to the hub's list without a sidebar order", () => {
    const hold = { order: ["c", "gone", "a"], at: "a", until: NOW + 1 };
    assert.deepEqual(navState(chats, sidebar, "a", hold, NOW).order.map((c) => c.id), ["c", "a"]);
    assert.deepEqual(navState(chats, undefined, "a", undefined, NOW).order.map((c) => c.id), ["a", "b", "c", "d"]);
  });
});

describe("chatNavKey", () => {
  it("shows the target chat as a tile in its status colour with the arrow", () => {
    const svg = chatNavKey("down", chat("x", { title: "Fix the build", status: "waiting" }), { now: 0 });
    assert.ok(svg.includes(C.tile.waiting));
    assert.ok(svg.includes(`stroke="${C.orange}"`), "arrow in the status colour");
    assert.ok(svg.includes(">Fix the build<"));
    assert.ok(svg.includes("matrix(1 0 0 -1 0 24)"), "down = the up arrow mirrored");
    assert.ok(!chatNavKey("up", chat("x"), { now: 0 }).includes("matrix(1 0 0 -1 0 24)"));
  });

  it("is a dimmed arrow when there's nothing that way", () => {
    const svg = chatNavKey("up", undefined);
    assert.ok(svg.includes('fill-opacity="0.65"'));
  });
});

describe("latestOnly", () => {
  it("runs one at a time and skips calls a later one replaced", async () => {
    const ran: string[] = [];
    let release!: () => void;
    const go = latestOnly(async (id: string) => {
      ran.push(id);
      if (id === "a") await new Promise<void>((r) => (release = r));
      return `opened ${id}`;
    });
    const p1 = go("a");
    const p2 = go("b");
    const p3 = go("c");
    release();
    assert.deepEqual(await Promise.all([p1, p2, p3]), ["opened c", "opened c", "opened c"]);
    assert.deepEqual(ran, ["a", "c"], "b was passed over");
    assert.equal(await go("d"), "opened d", "idle again afterwards");
  });

  it("recovers after a failure", async () => {
    const go = latestOnly(async (n: number) => {
      if (n === 1) throw new Error("boom");
      return n;
    });
    await assert.rejects(go(1), /boom/);
    assert.equal(await go(2), 2);
  });
});
