// Which account live usage would read: Claude Code's own sign-in (the one `claude auth login` made — the plugin's
// usage process runs on it) against the account the Claude app uses. They drift apart when the app signs in to another
// account or organization; Claude Code then answers for the old one (no numbers at all once that plan has ended), so
// the keys would show nothing — or another account's usage. Both are read from local files, read-only:
//   • Claude Code: ~/.claude.json (or $CLAUDE_CONFIG_DIR/.claude.json) → oauthAccount { organizationUuid,
//     organizationName } — written by its own sign-in. (The app's chats run on the app's sign-in, which doesn't
//     change it: measured on 2.1.286 with the app on another organization.)
//   • The app: its chat files are claude-code-sessions/<account>/<organization>/local_<id>.json — the folder of the
//     chat written last, among the signed-in account's folders (config.json lastKnownAccountUuid), is the
//     organization it uses now; else the organization of its newest usage sample (plan-usage-history.json "org").
// Unknown on either side = no verdict (live usage goes ahead).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { appConfigFile, desktopSessionsDir, planUsageFile } from "./paths.ts";

export interface CliAccount {
  org: string;
  orgName?: string;
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** Claude Code's global config file (~/.claude.json, or under $CLAUDE_CONFIG_DIR). */
export const claudeJsonFile = (env: NodeJS.ProcessEnv = process.env): string =>
  path.join(env.CLAUDE_CONFIG_DIR?.trim() || os.homedir(), ".claude.json");

/** The organization of Claude Code's own sign-in, or undefined (not signed in, unreadable). */
export function cliAccount(file = claudeJsonFile()): CliAccount | undefined {
  try {
    const d = JSON.parse(fs.readFileSync(file, "utf8")) as { oauthAccount?: { organizationUuid?: unknown; organizationName?: unknown } };
    const org = str(d.oauthAccount?.organizationUuid);
    return org ? { org, ...(str(d.oauthAccount?.organizationName) ? { orgName: str(d.oauthAccount?.organizationName) } : {}) } : undefined;
  } catch {
    return undefined;
  }
}

/** The account the Claude app is signed in to (config.json lastKnownAccountUuid), or undefined. */
export function appAccount(configFile = appConfigFile()): string | undefined {
  try {
    return str((JSON.parse(fs.readFileSync(configFile, "utf8")) as { lastKnownAccountUuid?: unknown }).lastKnownAccountUuid);
  } catch {
    return undefined;
  }
}

export interface ChatFolder {
  account: string;
  org: string;
}

/** The <account>/<organization> folder of the chats the app lists now: the one holding the chat file written last —
 *  among the signed-in account's folders when it has any (another account's chats aren't in the app's list). */
export function currentChatFolder(files: Iterable<ChatFolder & { mtimeMs: number }>, account?: string): ChatFolder | undefined {
  let newest: (ChatFolder & { mtimeMs: number }) | undefined;
  let own: (ChatFolder & { mtimeMs: number }) | undefined;
  for (const f of files) {
    if (!newest || f.mtimeMs > newest.mtimeMs) newest = f;
    if (account && f.account === account && (!own || f.mtimeMs > own.mtimeMs)) own = f;
  }
  const best = own ?? newest;
  return best && { account: best.account, org: best.org };
}

/** The organization the Claude app uses: currentChatFolder's, else its newest usage sample's. undefined when neither
 *  says. */
export function appOrg(sessionsDir = desktopSessionsDir(), usageFile = planUsageFile(), configFile = appConfigFile()): string | undefined {
  const files: Array<ChatFolder & { mtimeMs: number }> = [];
  const dirs = (dir: string): string[] => {
    try {
      return fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith("."))
        .map((e) => e.name);
    } catch {
      return [];
    }
  };
  for (const account of dirs(sessionsDir)) {
    for (const org of dirs(path.join(sessionsDir, account))) {
      const folder = path.join(sessionsDir, account, org);
      let names: string[];
      try {
        names = fs.readdirSync(folder).filter((f) => /^local_[\w-]+\.json$/.test(f));
      } catch {
        continue;
      }
      for (const f of names) {
        try {
          files.push({ account, org, mtimeMs: fs.statSync(path.join(folder, f)).mtimeMs });
        } catch {
          // gone meanwhile
        }
      }
    }
  }
  const current = currentChatFolder(files, appAccount(configFile));
  if (current) return current.org;
  try {
    const d = JSON.parse(fs.readFileSync(usageFile, "utf8")) as { samples?: Array<{ t?: unknown; org?: unknown }> };
    const last = (Array.isArray(d.samples) ? d.samples : []).filter((s) => typeof s?.t === "number").sort((a, b) => (b.t as number) - (a.t as number))[0];
    return str(last?.org);
  } catch {
    return undefined;
  }
}

export interface AccountMismatch {
  /** Claude Code's organization (and its name, for the message). */
  cliOrg: string;
  cliOrgName?: string;
  /** The app's organization. */
  appOrg: string;
}

/** Claude Code is signed in to another organization than the app uses; undefined when they match or either is
 *  unknown. (checkAccounts() reads both from this Mac.) */
export function accountMismatch(cli: CliAccount | undefined, app: string | undefined): AccountMismatch | undefined {
  if (!cli || !app || cli.org === app) return undefined;
  return { cliOrg: cli.org, ...(cli.orgName ? { cliOrgName: cli.orgName } : {}), appOrg: app };
}

/** accountMismatch for this Mac's files. */
export const checkAccounts = (): AccountMismatch | undefined => accountMismatch(cliAccount(), appOrg());
