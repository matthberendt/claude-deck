// Claude Design (not in Codex): the vector pen nib. Press = Claude Design (claude.ai/design, or the PI's page) in the
// default browser. Never touches the Claude app, so it needs no Accessibility permission.

import { openWebPage } from "../ops.ts";
import { designKey } from "../render/keys.ts";
import { ClaudeAction, type Inst } from "./base.ts";
import { DESIGN_URL, type DesignSettings, designUrl } from "./settings.ts";

export class DesignAction extends ClaudeAction<DesignSettings> {
  constructor() {
    super("design");
  }

  protected override keySvg(): string {
    return designKey();
  }

  protected override pressKey(inst: Inst<DesignSettings>) {
    const url = designUrl(inst.settings);
    return openWebPage(url, url === DESIGN_URL ? "Claude Design" : url);
  }
}
