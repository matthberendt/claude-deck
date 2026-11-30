// Memory (not in the Codex plugin): how much RAM a Mac uses — this one, or another Mac that shares its memory on the
// network (src/system/memory.ts; nothing logs in to it).
// Label ("M4"), Memory Used in %, "used / total GB", swap or memory pressure, and a bar in the pressure colour.
// Press: keep the Mac awake, or let it sleep again — this Mac through KeepingYouAwake (like the Keep Awake key),
// another Mac through its keep-awake control (sleep disabled, lid closed too; set up once there —
// src/system/awake-remote.ts). A coral cup on the key while it's kept awake. Never touches the Claude app.

import { memoryKey, withBadge } from "../render/keys.ts";
import { keepAwake } from "../system/keep-awake.ts";
import { memory } from "../system/memory.ts";
import type { ActionResult } from "../types.ts";
import { ClaudeAction, type Inst } from "./base.ts";
import { memoryView } from "./logic.ts";
import { memoryHost, memoryLabel, type MemorySettings } from "./settings.ts";

export class MemoryAction extends ClaudeAction<MemorySettings> {
  constructor() {
    super("memory");
    memory.on("change", () => this.renderAll());
    keepAwake.on("change", () => this.renderAll());
  }

  protected override keySvg(inst: Inst<MemorySettings>): string {
    const host = memoryHost(inst.settings);
    const view = memoryView(host === undefined ? undefined : memory.state(host), memoryLabel(inst.settings), host);
    if (host === "" && keepAwake.state.active && view.percent !== undefined) view.awake = true; // KeepingYouAwake is on
    const svg = memoryKey(view);
    return view.attention ? withBadge(svg, "attention") : svg;
  }

  protected override pressKey(inst: Inst<MemorySettings>): Promise<ActionResult> | ActionResult {
    const host = memoryHost(inst.settings);
    if (host === undefined) return { ok: false, message: "The Mac isn't a network name (e.g. MacBook-Pro-M4.local)", feedback: "alert" };
    if (host === "") return keepAwake.press("toggle");
    return this.toggleAwake(host);
  }

  /** Another Mac: keep it awake (sleep disabled, lid closed too) or let it sleep again. */
  private async toggleAwake(host: string): Promise<ActionResult> {
    const st = memory.state(host);
    const on = st.awake !== true;
    const name = memoryView(st, "", host).label;
    const r = await memory.setAwake(host, on);
    if (!r.ok) {
      if (r.problem === "not-set-up") return { ok: false, message: `Keep awake isn't set up on ${host} yet — run the setup command from this key's settings there once (it asks for that Mac's password).`, feedback: "alert" };
      return { ok: false, message: `Couldn't reach ${host}: ${r.error}`, feedback: "alert" };
    }
    if (r.awake !== on)
      return { ok: false, message: `${name} didn't switch — its keep-awake control has another token. Run the setup command from this key's settings there again.`, feedback: "alert" };
    return { ok: true, message: on ? `${name} stays awake, lid closed too` : `${name} can sleep again` };
  }

  /** A feed runs for every host a visible Memory key shows. */
  protected override instancesChanged(): void {
    const hosts = new Set<string>();
    for (const i of this.instances()) {
      const h = memoryHost(i.settings);
      if (h !== undefined) hosts.add(h);
    }
    memory.watch(hosts);
    keepAwake.setWatching(hosts.has(""), "memory"); // this Mac's key shows KeepingYouAwake's cup
  }
}
