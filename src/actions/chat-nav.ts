// Switch Chat (not in the Codex plugin): ↑ / ↓ through the chats in the order of the Claude app's sidebar (Pinned,
// your groups, then the other chats; claude/sidebar.ts). The key shows the chat a press goes to (an Activity tile
// with an arrow), dimmed when there is none that way. A press makes that chat the selected one at once — so the keys
// move on and quick presses step one chat each — and opens it in the Claude app; presses that come faster than the
// app switches only open the last chat they reached. While you step, the order stays as it was at the first press
// (NavHold): opening a chat can move it to the top of its section.

import type { KeyDownEvent } from "@elgato/streamdeck";
import { hub } from "../hub.ts";
import { openChatOp } from "../ops.ts";
import { chatNavKey } from "../render/keys.ts";
import type { Chat, Snapshot } from "../types.ts";
import { ClaudeAction, type Inst } from "./base.ts";
import { latestOnly, type NavHold, navState, neighborChat } from "./logic.ts";
import { chatNavDirection, type ChatNavSettings } from "./settings.ts";

/** Opens the chats Switch Chat presses reach: one at a time, skipping any that a later press already went past. */
const switcher = latestOnly((chat: Chat) => openChatOp(chat));

/** How long the stepping order holds after a press (each press renews it). */
export const NAV_HOLD_MS = 30_000;

export class ChatNavAction extends ClaudeAction<ChatNavSettings> {
  /** Shared by the ↑ and ↓ keys. */
  private hold: NavHold | undefined;
  private holdTimer: NodeJS.Timeout | undefined;

  constructor() {
    super("chat-nav");
  }

  private state(snap: Snapshot): { order: Chat[]; at: string | undefined } {
    return navState(snap.chats, snap.sidebar, snap.selected?.id, this.hold, Date.now());
  }

  private target(inst: Inst<ChatNavSettings>, snap: Snapshot): Chat | undefined {
    const { order, at } = this.state(snap);
    return neighborChat(order, at, chatNavDirection(inst.settings));
  }

  /** Hold this order (the keys show steps in it) until NAV_HOLD_MS after the last press. */
  private holdOrder(order: Chat[], at: string): void {
    this.hold = { order: order.map((c) => c.id), at, until: Date.now() + NAV_HOLD_MS };
    clearTimeout(this.holdTimer);
    this.holdTimer = setTimeout(() => {
      this.hold = undefined;
      this.renderAll(); // back to the sidebar's order as it is now
    }, NAV_HOLD_MS + 50);
    this.holdTimer.unref?.();
  }

  protected override keySvg(inst: Inst<ChatNavSettings>, snap: Snapshot): string {
    return chatNavKey(chatNavDirection(inst.settings), this.target(inst, snap), { now: Date.now() });
  }

  /** Not used: presses go through onKeyDown (every press counts, even while the app is still switching). */
  protected override pressKey(): undefined {
    return undefined;
  }

  override async onKeyDown(ev: KeyDownEvent<ChatNavSettings>): Promise<void> {
    const inst = this.track(ev.action, ev.payload);
    const dir = chatNavDirection(inst.settings);
    const { order, at } = this.state(this.snapshotNow());
    const chat = neighborChat(order, at, dir);
    const report = this.late(inst);
    if (!chat) {
      report({ ok: true, message: order.length ? `Already at the ${dir === "up" ? "top" : "bottom"} of the list` : "No Claude Code chats yet" });
      return;
    }
    this.holdOrder(order, chat.id);
    hub.pick(chat.id); // the keys show the next step at once
    try {
      report(await switcher(chat));
    } catch (err) {
      report({ ok: false, message: `Something went wrong: ${err instanceof Error ? err.message : String(err)}`, feedback: "alert" });
    }
  }
}
