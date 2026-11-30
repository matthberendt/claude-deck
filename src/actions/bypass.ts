// Bypass Permissions (not in Codex): a shield with a slash — accent filled while the selected chat runs in Bypass
// permissions, white outline when it doesn't, dim without a chat. Press = into Bypass permissions, or (in it) back to
// the mode it came from (PI: or a fixed mode). Same path as Plan Mode: ops.ts picks the row in the app's mode menu
// (⌘⇧M) — which offers it only once Bypass permissions is allowed in the app's settings — and confirms it from the
// chat's session file in the background; a change that never lands comes back through `late` (⚠ on the key).

import { toggleBypass } from "../ops.ts";
import { bypassKey } from "../render/keys.ts";
import type { Snapshot } from "../types.ts";
import { ClaudeAction, type Inst } from "./base.ts";
import { bypassState } from "./logic.ts";
import { bypassExit, type BypassSettings } from "./settings.ts";

export class BypassAction extends ClaudeAction<BypassSettings> {
  constructor() {
    super("bypass", { needsKeys: true });
  }

  protected override keySvg(_inst: unknown, snap: Snapshot): string {
    return bypassKey({ state: bypassState(snap.selected) });
  }

  protected override pressKey(inst: Inst<BypassSettings>) {
    return toggleBypass(bypassExit(inst.settings), this.late(inst));
  }
}
