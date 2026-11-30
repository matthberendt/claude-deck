// accounts.ts: which organization Claude Code's own sign-in belongs to (~/.claude.json) against the one the Claude app
// uses (the folder of its newest chat file — within its signed-in account — else its newest usage sample) — on private
// temp files.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { accountMismatch, appAccount, appOrg, claudeJsonFile, cliAccount, currentChatFolder } from "../src/claude/accounts.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "claude-code-accounts-test-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

let n = 0;
const dir = (): string => fs.mkdtempSync(path.join(tmp, `d${n++}-`));
const write = (file: string, data: unknown, mtimeSec?: number): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data));
  if (mtimeSec !== undefined) fs.utimesSync(file, mtimeSec, mtimeSec);
};

describe("cliAccount", () => {
  it("reads oauthAccount's organization (and its name)", () => {
    const f = path.join(dir(), ".claude.json");
    write(f, { numStartups: 3, oauthAccount: { emailAddress: "me@example.com", organizationUuid: "org-1", organizationName: "My Org" } });
    assert.deepEqual(cliAccount(f), { org: "org-1", orgName: "My Org" });
    write(f, { oauthAccount: { organizationUuid: "org-2" } });
    assert.deepEqual(cliAccount(f), { org: "org-2" });
  });

  it("no sign-in, no file or a broken one: undefined", () => {
    const d = dir();
    assert.equal(cliAccount(path.join(d, "missing.json")), undefined);
    write(path.join(d, "a.json"), { oauthAccount: {} });
    assert.equal(cliAccount(path.join(d, "a.json")), undefined);
    write(path.join(d, "b.json"), "{ not json");
    assert.equal(cliAccount(path.join(d, "b.json")), undefined);
  });

  it("lives in the home folder, or under CLAUDE_CONFIG_DIR", () => {
    assert.equal(claudeJsonFile({}), path.join(os.homedir(), ".claude.json"));
    assert.equal(claudeJsonFile({ CLAUDE_CONFIG_DIR: "/x/cfg" }), "/x/cfg/.claude.json");
  });
});

describe("appOrg", () => {
  it("the organization folder of the chat file written last", () => {
    const d = dir();
    write(path.join(d, "acct-old", "org-old", "local_a.json"), {}, 1_000);
    write(path.join(d, "acct-old", "org-old", "local_b.json"), {}, 2_000);
    write(path.join(d, "acct-new", "org-new", "local_c.json"), {}, 3_000);
    write(path.join(d, "acct-new", "org-new", "notes.txt"), "x", 9_000);
    const none = path.join(d, "none.json");
    assert.equal(appOrg(d, none, none), "org-new");
    write(path.join(d, "acct-old", "org-old", "local_b.json"), {}, 4_000);
    assert.equal(appOrg(d, none, none), "org-old");
  });

  it("only the signed-in account's folders count when it has any", () => {
    const d = dir();
    const none = path.join(d, "none.json");
    const config = path.join(d, "config.json");
    write(path.join(d, "acct-new", "org-new", "local_a.json"), {}, 1_000);
    write(path.join(d, "acct-old", "org-old", "local_b.json"), {}, 2_000); // the old account's chat, touched later
    write(config, { lastKnownAccountUuid: "acct-new" });
    assert.equal(appOrg(d, none, config), "org-new");
    write(config, { lastKnownAccountUuid: "acct-without-chats" });
    assert.equal(appOrg(d, none, config), "org-old");
  });

  it("without chat files: the organization of the newest usage sample; else undefined", () => {
    const d = dir();
    const usage = path.join(d, "plan-usage-history.json");
    write(usage, { version: 2, samples: [{ t: 2, org: "org-b", u: {} }, { t: 1, org: "org-a", u: {} }] });
    const none = path.join(d, "none.json");
    assert.equal(appOrg(path.join(d, "sessions"), usage, none), "org-b");
    assert.equal(appOrg(path.join(d, "sessions"), path.join(d, "missing.json"), none), undefined);
  });
});

describe("appAccount", () => {
  it("config.json lastKnownAccountUuid; missing, empty or broken: undefined", () => {
    const d = dir();
    write(path.join(d, "a.json"), { updaterLastSeenVersion: "2.0", lastKnownAccountUuid: "acct-1" });
    assert.equal(appAccount(path.join(d, "a.json")), "acct-1");
    write(path.join(d, "b.json"), { lastKnownAccountUuid: "" });
    assert.equal(appAccount(path.join(d, "b.json")), undefined);
    write(path.join(d, "c.json"), "{ not json");
    assert.equal(appAccount(path.join(d, "c.json")), undefined);
    assert.equal(appAccount(path.join(d, "missing.json")), undefined);
  });
});

describe("currentChatFolder", () => {
  const files = [
    { account: "a", org: "o1", mtimeMs: 1 },
    { account: "a", org: "o2", mtimeMs: 3 },
    { account: "b", org: "o3", mtimeMs: 5 },
  ];
  it("the folder written last, within the signed-in account when it has folders", () => {
    assert.deepEqual(currentChatFolder(files, "a"), { account: "a", org: "o2" });
    assert.deepEqual(currentChatFolder(files, "b"), { account: "b", org: "o3" });
    assert.deepEqual(currentChatFolder(files, undefined), { account: "b", org: "o3" });
    assert.deepEqual(currentChatFolder(files, "c"), { account: "b", org: "o3" });
    assert.equal(currentChatFolder([], "a"), undefined);
  });
});

describe("accountMismatch", () => {
  it("only when both are known and differ", () => {
    assert.deepEqual(accountMismatch({ org: "a", orgName: "A" }, "b"), { cliOrg: "a", cliOrgName: "A", appOrg: "b" });
    assert.deepEqual(accountMismatch({ org: "a" }, "b"), { cliOrg: "a", appOrg: "b" });
    assert.equal(accountMismatch({ org: "a" }, "a"), undefined);
    assert.equal(accountMismatch(undefined, "a"), undefined);
    assert.equal(accountMismatch({ org: "a" }, undefined), undefined);
  });
});
