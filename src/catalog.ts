// The plugin's actions — modelled on Elgato's "ChatGPT & Codex" plugin, for the Claude desktop app (Claude Code).
// The manifest is generated from this list (scripts/gen-manifest.ts).

export const PLUGIN_UUID = "com.local.claudecode";
export const PLUGIN_NAME = "Claude Code";

export type Controller = "Keypad" | "Encoder" | "Neo";

export interface ActionDef {
  id: string;
  name: string;
  tooltip: string;
  controllers: Controller[];
  /** Encoder (dial) trigger descriptions shown in the Stream Deck app. */
  dial?: { rotate?: string; push?: string; touch?: string; longTouch?: string };
  /** Static image ids (imgs/actions/<icon>.svg for the action list, imgs/keys/<icon>.svg as the default key image). */
  icon: string;
  /** Allowed in Multi Actions (false for stateful list actions). */
  multi?: boolean;
}

export const ACTIONS: ActionDef[] = [
  {
    id: "activity",
    name: "Activity",
    tooltip: "Follow a chat: its status (working, waiting for input, ready) and latest activity. Press to open it in the Claude app.",
    controllers: ["Keypad", "Encoder", "Neo"],
    dial: { rotate: "Browse chats", push: "Open chat", touch: "Open chat" },
    icon: "chat",
    multi: false,
  },
  {
    id: "chat-nav",
    name: "Switch Chat",
    tooltip: "Go up or down through your chats (newest first). The key shows the chat a press opens.",
    controllers: ["Keypad"],
    icon: "arrow-down",
    multi: false,
  },
  { id: "new-chat", name: "New Chat", tooltip: "Start a new Claude Code chat in the Claude desktop app.", controllers: ["Keypad"], icon: "compose" },
  {
    id: "agent",
    name: "Start Agent",
    tooltip: "Start a new Claude Code chat that goes straight to work on the instructions you set (e.g. a release). Press twice to start.",
    controllers: ["Keypad"],
    icon: "rocket",
  },
  { id: "dictate", name: "Dictate", tooltip: "Dictate a prompt into the selected chat (macOS Dictation).", controllers: ["Keypad"], icon: "mic" },
  { id: "send-prompt", name: "Send Prompt", tooltip: "Send a configured prompt to the selected chat.", controllers: ["Keypad"], icon: "send" },
  { id: "steer", name: "Steer", tooltip: "Give additional direction while the selected chat is working.", controllers: ["Keypad"], icon: "steer" },
  {
    id: "run-skill",
    name: "Run Skill",
    tooltip: "Run a configured skill in the selected chat.",
    controllers: ["Keypad", "Encoder"],
    dial: { rotate: "Browse skills", push: "Run skill", touch: "Run skill" },
    icon: "skill",
  },
  { id: "stop", name: "Stop", tooltip: "Stop active work in the selected chat.", controllers: ["Keypad"], icon: "stop" },
  {
    id: "archive",
    name: "Archive",
    tooltip: "Archive the selected chat in the Claude app (⌘⌥A). Not while it's working.",
    controllers: ["Keypad"],
    icon: "archive",
  },
  { id: "model", name: "Model", tooltip: "Choose which model the selected chat uses.", controllers: ["Keypad"], icon: "model" },
  { id: "effort", name: "Effort", tooltip: "Adjust reasoning effort for the selected chat (including Ultracode).", controllers: ["Keypad"], icon: "effort" },
  { id: "speed", name: "Speed", tooltip: "Switch between Standard and Fast when the model offers fast mode.", controllers: ["Keypad"], icon: "bolt" },
  {
    id: "plan-mode",
    name: "Plan Mode",
    tooltip: "Switch the selected chat into Plan mode (Claude plans before it changes anything) and back.",
    controllers: ["Keypad"],
    icon: "plan",
  },
  {
    id: "bypass",
    name: "Bypass Permissions",
    tooltip: "Switch the selected chat to Bypass permissions (Claude runs without permission prompts) and back.",
    controllers: ["Keypad"],
    icon: "bypass",
  },
  {
    id: "usage",
    name: "Usage",
    tooltip: "View usage: your plan's limits (live every minute from Claude Code, else as the Claude app recorded them), otherwise the selected chat's context window.",
    controllers: ["Keypad", "Encoder", "Neo"],
    dial: { rotate: "Switch view", push: "Refresh", touch: "Refresh" },
    icon: "usage",
  },
  {
    id: "toggle-panel",
    name: "Toggle Panel",
    tooltip: "Show or hide a Claude panel: Review (diff), Terminal, Browser, Files, Side chat or Plan.",
    controllers: ["Keypad"],
    icon: "panel-bottom",
  },
  {
    id: "keep-awake",
    name: "Keep Awake",
    tooltip: "Keep your Mac awake with KeepingYouAwake. Press to turn it on or off.",
    controllers: ["Keypad"],
    icon: "cup",
  },
  {
    id: "memory",
    name: "Memory",
    tooltip: "RAM in use on this Mac, or on another Mac over SSH, with memory pressure. Press: Activity Monitor (this Mac) or reconnect.",
    controllers: ["Keypad"],
    icon: "memory",
  },
  {
    id: "design",
    name: "Claude Design",
    tooltip: "Open Claude Design (claude.ai/design) in your browser.",
    controllers: ["Keypad"],
    icon: "design",
  },
  {
    id: "power",
    name: "Power",
    tooltip: "Move between model and reasoning configurations from a single dial.",
    controllers: ["Encoder"],
    dial: { rotate: "Faster ↔ Smarter", push: "Apply", touch: "Apply" },
    icon: "bolt",
  },
];

export const actionUuid = (id: string): string => `${PLUGIN_UUID}.${id}`;

/** Panels for Toggle Panel (documented Code-tab shortcuts, plus ⌘⇧F for Files; Plan has no shortcut: it is the
 *  "Plan" row of the title bar's View options menu). */
export const PANELS = [
  { id: "review", label: "Review", icon: "panel-review" },
  { id: "terminal", label: "Terminal", icon: "panel-terminal" },
  { id: "browser", label: "Browser", icon: "panel-browser" },
  { id: "files", label: "Files", icon: "panel-files" },
  { id: "sideChat", label: "Side chat", icon: "panel-side-chat" },
  { id: "plan", label: "Plan", icon: "panel-plan" },
] as const;
