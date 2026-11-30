// Start Agent (not in the Codex plugin): the key's instructions — e.g. "Release": merge the PRs, build, TestFlight,
// README, deploy — either as a new Claude Code chat that starts on them at once (ops.startAgent: the new chat is
// opened with them pre-filled and Return is only pressed once its prompt box holds them), or pasted into the open
// chat's prompt box for you to send (ops.pasteIntoChat). The key shows a rocket and its name. It can take two presses:
// the first arms it ("Press again", in coral, for ARM_MS), the second acts.

import { pasteIntoChat, startAgent } from "../ops.ts";
import { agentKey } from "../render/keys.ts";
import { ClaudeAction, type Inst } from "./base.ts";
import { agentConfirm, agentDeliver, agentFolder, agentLook, agentName, agentPrompt, type AgentSettings } from "./settings.ts";

/** How long a first press keeps the key armed. */
export const ARM_MS = 3000;

export class AgentAction extends ClaudeAction<AgentSettings> {
  constructor() {
    super("agent", { needsKeys: true });
  }

  private armed(inst: Inst<AgentSettings>): boolean {
    return typeof inst.state.armedUntil === "number" && Date.now() < inst.state.armedUntil;
  }

  protected override keySvg(inst: Inst<AgentSettings>): string {
    return agentKey({ name: agentName(inst.settings), armed: this.armed(inst), empty: !agentPrompt(inst.settings), iconOnly: agentLook(inst.settings) === "icon" });
  }

  protected override pressKey(inst: Inst<AgentSettings>) {
    if (agentConfirm(inst.settings) === "twice" && agentPrompt(inst.settings) && !this.armed(inst)) {
      inst.state.armedUntil = Date.now() + ARM_MS;
      const t = setTimeout(() => this.render(inst), ARM_MS + 30);
      t.unref?.();
      this.render(inst);
      return undefined; // armed: nothing to report yet
    }
    inst.state.armedUntil = undefined;
    this.render(inst);
    if (agentDeliver(inst.settings) === "paste") return pasteIntoChat(agentName(inst.settings), agentPrompt(inst.settings));
    const folder = agentFolder(inst.settings);
    return startAgent({ name: agentName(inst.settings), prompt: agentPrompt(inst.settings), ...(folder ? { folder } : {}) });
  }
}
