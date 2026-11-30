// desktop-store.ts: which of the app's chat files make the chat list — on private temp folders laid out like
// claude-code-sessions/<account>/<organization>/local_<id>.json, with the app's config.json beside them.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { DesktopStore } from "../src/claude/desktop-store.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "claude-code-store-test-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

let n = 0;
const dir = (): string => fs.mkdtempSync(path.join(tmp, `d${n++}-`));
const write = (file: string, data: unknown, mtimeSec?: number): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data));
  if (mtimeSec !== undefined) fs.utimesSync(file, mtimeSec, mtimeSec);
};
const chat = (root: string, account: string, org: string, id: string, over: Record<string, unknown> = {}, mtimeSec = 1_000): void =>
  write(path.join(root, account, org, `local_${id}.json`), { sessionId: `local_${id}`, title: id, lastActivityAt: mtimeSec * 1000, ...over }, mtimeSec);
const titles = (store: DesktopStore): string[] => store.read().map((c) => c.title);

describe("DesktopStore.read", () => {
  it("skips archived chats, newest activity first", () => {
    const d = dir();
    chat(d, "acct", "org", "a", {}, 1_000);
    chat(d, "acct", "org", "b", { isArchived: true }, 2_000);
    chat(d, "acct", "org", "c", {}, 3_000);
    assert.deepEqual(titles(new DesktopStore(d, path.join(d, "none.json"))), ["c", "a"]);
  });

  it("only the signed-in account's chats, even when another account's file is newer", () => {
    const d = dir();
    const config = path.join(d, "config.json");
    chat(d, "acct-new", "org-new", "mine", {}, 1_000);
    chat(d, "acct-old", "org-old", "theirs", {}, 2_000); // the old account's chat, still not archived there
    write(config, { lastKnownAccountUuid: "acct-new" });
    const store = new DesktopStore(d, config);
    assert.deepEqual(titles(store), ["mine"]);
    write(config, { lastKnownAccountUuid: "acct-old", other: 1 }); // signed back in to the old account
    assert.deepEqual(titles(store), ["theirs"]);
  });

  it("within the account, the organization written last; unknown account: the folder written last", () => {
    const d = dir();
    const config = path.join(d, "config.json");
    chat(d, "acct", "org-1", "one", {}, 1_000);
    chat(d, "acct", "org-2", "two", {}, 2_000);
    chat(d, "other", "org-3", "three", {}, 3_000);
    write(config, { lastKnownAccountUuid: "acct" });
    assert.deepEqual(titles(new DesktopStore(d, config)), ["two"]);
    assert.deepEqual(titles(new DesktopStore(d, path.join(d, "none.json"))), ["three"]);
  });
});
