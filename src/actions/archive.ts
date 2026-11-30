// Archive (not in the Codex plugin): archive the selected chat in the Claude app (its own ⌘⌥A). An archive box; dim
// without a chat or while the chat is working (the app doesn't archive a working chat). Archived chats can be brought
// back from the app's archived list.

import { archiveChat } from "../ops.ts";
import { archiveKey } from "../render/keys.ts";
import type { Snapshot } from "../types.ts";
import { ClaudeAction } from "./base.ts";
import type { ArchiveSettings } from "./settings.ts";

export class ArchiveAction extends ClaudeAction<ArchiveSettings> {
  constructor() {
    super("archive", { needsKeys: true });
  }

  protected override keySvg(_inst: unknown, snap: Snapshot): string {
    return archiveKey({ enabled: !!snap.selected && snap.selected.status !== "working" });
  }

  protected override pressKey() {
    return archiveChat();
  }
}
