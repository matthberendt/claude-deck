// Keep another Mac awake — lid closed too — from its Memory key. caffeinate can't do that (closing a MacBook's lid
// sleeps it whatever assertions are held); only `pmset -a disablesleep 1` does, and that needs root. So the other Mac
// gets, once, a root LaunchDaemon (awakeSetupCommand — run there with sudo, by the user) that launchd runs per
// connection on AWAKE_PORT (inetd style, no server process). It reads one line, "<token> on|off|status":
//   • with this plugin's token for that Mac: on → pmset -a disablesleep 1, off → … 0 (fixed commands, nothing else);
//   • always answers with pmset's own line, "SleepDisabled 0|1" — the state, which isn't secret.
// The token (random, per Mac) lives in ~/.config/claude-code-deck/awake-tokens.json here and inside the daemon's plist
// there; without it nobody on the network can switch the Mac's sleep.

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const AWAKE_PORT = 47475;
export const AWAKE_LABEL = "com.local.claudecode.awake";
const DAEMON = `/Library/LaunchDaemons/${AWAKE_LABEL}.plist`;

/** The daemon's program (bash: `read -t`). `token` is hex, so it needs no quoting. */
export function awakeScript(token: string): string {
  if (!/^[0-9a-f]{16,64}$/.test(token)) throw new Error("bad token");
  return [
    "read -r -t 5 tok cmd || exit 0",
    `if [ "$tok" = "${token}" ]; then case "$cmd" in on) /usr/bin/pmset -a disablesleep 1 >/dev/null 2>&1;; off) /usr/bin/pmset -a disablesleep 0 >/dev/null 2>&1;; esac; fi`,
    "/usr/bin/pmset -g | /usr/bin/grep -m1 SleepDisabled",
  ].join("\n");
}

const xml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function awakePlist(token: string, port = AWAKE_PORT): string {
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">`,
    `<plist version="1.0"><dict>`,
    `<key>Label</key><string>${AWAKE_LABEL}</string>`,
    `<key>ProgramArguments</key><array><string>/bin/bash</string><string>-c</string><string>${xml(awakeScript(token))}</string></array>`,
    `<key>inetdCompatibility</key><dict><key>Wait</key><false/></dict>`,
    `<key>Sockets</key><dict><key>Listeners</key><dict><key>SockServiceName</key><string>${port}</string></dict></dict>`,
    `</dict></plist>`,
  ].join("\n");
}

/** A shell word in single quotes. */
const sq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * Run once in Terminal on the other Mac (asks for its password: the daemon runs as root). One line on purpose: in a
 * pasted multi-line command, sudo's password prompt swallows the lines still waiting after it (the one that starts
 * the daemon), so the file gets written but nothing runs.
 */
export function awakeSetupCommand(token: string, port = AWAKE_PORT): string {
  const lines = awakePlist(token, port).split("\n").map(sq).join(" ");
  return (
    `printf '%s\\n' ${lines} | sudo tee ${DAEMON} >/dev/null && ` +
    `{ sudo launchctl bootout system/${AWAKE_LABEL} 2>/dev/null; sudo launchctl bootstrap system ${DAEMON} && echo "Keep-awake control is on (port ${port})"; }`
  );
}

/** Loads the daemon when its file is already there (a setup whose last line didn't run). */
export const AWAKE_LOAD_COMMAND = `sudo launchctl bootstrap system ${DAEMON} && echo "Keep-awake control is on"`;

/** Removes it again (and lets the Mac sleep). */
export const AWAKE_REMOVE_COMMAND = `sudo pmset -a disablesleep 0; sudo launchctl bootout system/${AWAKE_LABEL}; sudo rm ${DAEMON}`;

/** "SleepDisabled\t\t1" → true; undefined when the reply doesn't say. */
export function parseAwakeReply(text: string): boolean | undefined {
  const m = /SleepDisabled\s+(\d)/.exec(text);
  return m ? m[1] !== "0" : undefined;
}

/** The request line: "<token> on|off|status" ("-" instead of a token for status). */
export const awakeRequest = (cmd: "on" | "off" | "status", token?: string): string => `${cmd === "status" ? "-" : token} ${cmd}\n`;

/** One random token per Mac, kept in a file only this user can read. */
export class AwakeTokens {
  private readonly file: string;

  constructor(file = path.join(os.homedir(), ".config", "claude-code-deck", "awake-tokens.json")) {
    this.file = file;
  }

  private read(): Record<string, string> {
    try {
      const d = JSON.parse(fs.readFileSync(this.file, "utf8")) as unknown;
      return d && typeof d === "object" ? (d as Record<string, string>) : {};
    } catch {
      return {};
    }
  }

  /** The token for a Mac (its name without a port), made on first use. */
  get(host: string): string {
    const key = host.replace(/:\d+$/, "").toLowerCase();
    const all = this.read();
    const have = all[key];
    if (typeof have === "string" && /^[0-9a-f]{32}$/.test(have)) return have;
    const token = crypto.randomBytes(16).toString("hex");
    all[key] = token;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
    return token;
  }
}
