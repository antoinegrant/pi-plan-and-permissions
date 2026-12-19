import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Mode } from "../src/core/modes.ts";
import { decide } from "../src/core/policy.ts";
import { emptyRules, isInsideProject, realPath, ruleForCall, type Rules, type ToolCall } from "../src/core/rules.ts";

// A cloned repo can ship symlinks (git stores them as-is), so links inside the project must not
// let a path that looks in-project reach outside it, a protected folder, or a denied file.
let root: string;
let home: string;
let project: string;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-perm-links-"));
  home = path.join(root, "home");
  project = path.join(home, "proj");
  fs.mkdirSync(path.join(home, ".ssh"), { recursive: true });
  fs.mkdirSync(path.join(project, ".git", "hooks"), { recursive: true });
  fs.mkdirSync(path.join(project, "src"), { recursive: true });
  fs.writeFileSync(path.join(home, ".ssh", "id_ed25519"), "key");
  fs.writeFileSync(path.join(home, ".zshrc"), "rc");
  fs.writeFileSync(path.join(project, ".env"), "SECRET=1");
  fs.writeFileSync(path.join(project, "src", "a.ts"), "");
  fs.symlinkSync(home, path.join(project, "docs")); // absolute link to a folder outside
  fs.symlinkSync("../.zshrc", path.join(project, "notes.md")); // relative link to a file outside
  fs.symlinkSync(".git/hooks", path.join(project, "hooks")); // link into a protected folder
  fs.symlinkSync(".env", path.join(project, "config.txt")); // link to a denied file
  fs.symlinkSync("../new-outside.txt", path.join(project, "dangling.txt")); // target doesn't exist yet
  fs.symlinkSync("src", path.join(project, "code")); // harmless link inside the project
});

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const call = (toolName: string, p: string): ToolCall => ({ toolName, input: { path: p }, cwd: project });
const run = (c: ToolCall, mode: Mode, rules: Partial<Rules> = {}) =>
  decide({ call: c, mode, rules: { ...emptyRules(), ...rules }, sessionAllow: [] }).type;

describe("realPath", () => {
  it("resolves links, keeps parts that don't exist yet, and follows dangling links", () => {
    const realHome = fs.realpathSync(home);
    expect(realPath(path.join(project, "docs", ".zshrc"))).toBe(path.join(realHome, ".zshrc"));
    expect(realPath(path.join(project, "docs", "new", "file.txt"))).toBe(path.join(realHome, "new", "file.txt"));
    expect(realPath(path.join(project, "dangling.txt"))).toBe(path.join(realHome, "new-outside.txt"));
  });
  it("does not loop forever on a symlink cycle", () => {
    fs.symlinkSync("loop-b", path.join(root, "loop-a"));
    fs.symlinkSync("loop-a", path.join(root, "loop-b"));
    expect(() => realPath(path.join(root, "loop-a"))).not.toThrow();
  });
});

describe("symlinks out of the project", () => {
  it("are not inside the project", () => {
    expect(isInsideProject("docs/.zshrc", project)).toBe(false);
    expect(isInsideProject("notes.md", project)).toBe(false);
    expect(isInsideProject("dangling.txt", project)).toBe(false);
    expect(isInsideProject("code/a.ts", project)).toBe(true);
    expect(isInsideProject("src/new.ts", project)).toBe(true);
  });
  it("acceptEdits asks before writing through them", () => {
    expect(run(call("write", "docs/.zshrc"), "acceptEdits")).toBe("ask");
    expect(run(call("write", "notes.md"), "acceptEdits")).toBe("ask");
    expect(run(call("write", "dangling.txt"), "acceptEdits")).toBe("ask");
    expect(run(call("write", "code/a.ts"), "acceptEdits")).toBe("allow");
  });
  it("reads through them ask", () => {
    expect(run(call("read", "docs/.ssh/id_ed25519"), "default")).toBe("ask");
    expect(run(call("read", "code/a.ts"), "default")).toBe("allow");
  });
  it("an allow rule on the in-project name does not cover the real file outside", () => {
    expect(run(call("write", "notes.md"), "default", { allow: ["Edit(*.md)"] })).toBe("ask");
    expect(run(call("write", "docs/.zshrc"), "default", { allow: ["Edit(docs/**)"] })).toBe("ask");
  });
});

describe("symlinks into protected folders and denied files", () => {
  it("edits through a link into .git/ ask", () => {
    expect(run(call("write", "hooks/pre-commit"), "acceptEdits")).toBe("ask");
    expect(run(call("write", "hooks/pre-commit"), "default", { allow: ["Edit"] })).toBe("ask");
  });
  it("a deny rule matches the real target as well as the name used", () => {
    expect(run(call("read", "config.txt"), "default", { deny: ["Read(.env*)"] })).toBe("deny");
    expect(run(call("read", "config.txt"), "bypassPermissions", { deny: ["Read(.env*)"] })).toBe("deny");
    expect(run(call("read", "config.txt"), "default", { deny: ["Read(config.txt)"] })).toBe("deny");
  });
});

describe("'always allow' through a symlink", () => {
  it("saves the real path, which covers the real file and nothing else", () => {
    const rule = ruleForCall(call("write", "code/a.ts"));
    expect(rule).toBe(`Edit(${path.join(fs.realpathSync(project), "src", "a.ts")})`);
    expect(run(call("write", "code/a.ts"), "default", { allow: [rule] })).toBe("allow");
    expect(run(call("write", "src/a.ts"), "default", { allow: [rule] })).toBe("allow");
    expect(run(call("write", "src/b.ts"), "default", { allow: [rule] })).toBe("ask");
  });
});
