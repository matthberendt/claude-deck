// Plan Mode (not in Codex): a clipboard with a checklist — accent filled while the selected chat is in Plan mode, white
// outline when it isn't, dim without a chat. Press = into Plan, or (in Plan) back to the mode it came from (PI: or a
// fixed mode). ops.ts picks the mode in the app's mode menu (⌘⇧M) and confirms it from the chat's session file in the
// background; a change that never lands comes back through `late` (⚠ on the key).

import { togglePlanMode } from "../ops.ts";
import { planModeKey } from "../render/keys.ts";
import type { Snapshot } from "../types.ts";
import { ClaudeAction, type Inst } from "./base.ts";
import { planModeState } from "./logic.ts";
import { planExit, type PlanModeSettings } from "./settings.ts";

export class PlanModeAction extends ClaudeAction<PlanModeSettings> {
  constructor() {
    super("plan-mode", { needsKeys: true });
  }

  protected override keySvg(_inst: unknown, snap: Snapshot): string {
    return planModeKey({ state: planModeState(snap.selected) });
  }

  protected override pressKey(inst: Inst<PlanModeSettings>) {
    return togglePlanMode(planExit(inst.settings), this.late(inst));
  }
}
