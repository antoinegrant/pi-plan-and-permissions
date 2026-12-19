import * as fs from "node:fs";
import * as path from "node:path";
import { BASH_TOOLS, EDIT_TOOLS, READ_TOOLS } from "./constants.ts";
import { globToRegExp } from "./glob.ts";
import { splitCommand, splitCommandLoose, writesFileByRedirect } from "./shell.ts";

export interface Rules {
  allow: string[];
  ask: string[];
  deny: string[];
}

export const emptyRules = (): Rules => ({ allow: [], ask: [], deny: [] });

/** What a call looks like to the policy: just a tool name, its arguments and the project root. */
export interface ToolCall {
  toolName: string;
  input: Record<string, unknown>;
  cwd: string;
}

export type Category = "Bash" | "Read" | "Edit" | "Other";

export function category(toolName: string): Category {
  if (BASH_TOOLS.has(toolName)) return "Bash";
  if (READ_TOOLS.has(toolName)) return "Read";
  if (EDIT_TOOLS.has(toolName)) return "Edit";
  return "Other";
}

/** The string a rule is matched against: the command for bash, the path/pattern otherwise. */
export function targetOf(call: Pick<ToolCall, "toolName" | "input">): string {
  const { toolName, input } = call;
  if (BASH_TOOLS.has(toolName)) return String(input.command ?? "");
  return String(input.path ?? input.file_path ?? input.pattern ?? "");
}

/**
 * Where a path really points: symlinks resolved, including a dangling final link (writing through
 * it creates its target). Parts that don't exist yet are kept as written. Never throws.
 */
export function realPath(p: string, depth = 0): string {
  const abs = path.resolve(p);
  if (depth > 40) return abs; // symlink loop
  const missing: string[] = [];
  let cur = abs;
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(cur), ...missing);
    } catch {
      try {
        // A link whose target doesn't exist yet: follow it by hand.
        if (fs.lstatSync(cur).isSymbolicLink()) {
          return path.join(realPath(path.resolve(path.dirname(cur), fs.readlinkSync(cur)), depth + 1), ...missing);
        }
      } catch {
        // cur doesn't exist: try its parent.
      }
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      missing.unshift(path.basename(cur));
      cur = parent;
    }
  }
}

/** Directories whose files change how git or this extension behave: edits there always need a prompt. */
const PROTECTED_DIRS: ReadonlySet<string> = new Set([".git", ".pi"]);

/** True if the path as written or where it really points is inside a .git/ or .pi/ folder. */
export function isProtectedPath(target: string, cwd: string): boolean {
  const abs = path.resolve(cwd, target);
  return [abs, realPath(abs)].some((p) => p.split(path.sep).some((part) => PROTECTED_DIRS.has(part)));
}

/** True only if the path is inside the project both as written and where it really points. */
export function isInsideProject(target: string, cwd: string): boolean {
  if (!target) return true;
  const inside = (base: string, p: string) => {
    const rel = path.relative(base, p);
    return !rel.startsWith("..") && !path.isAbsolute(rel);
  };
  const abs = path.resolve(cwd, target);
  return inside(cwd, abs) && inside(realPath(cwd), realPath(abs));
}

interface ParsedRule {
  tool: string;
  spec?: string;
}

/** `Bash(npm run test:*)` -> { tool: "Bash", spec: "npm run test:*" }; `Edit` -> { tool: "Edit" }. */
export function parseRule(rule: string): ParsedRule | undefined {
  const m = /^(\w+)(?:\((.*)\))?$/.exec(rule.trim());
  return m ? { tool: m[1], spec: m[2] } : undefined;
}

function matchesBashSpec(spec: string, cmd: string): boolean {
  // "npm run test:*" is a prefix rule: the command alone, or followed by a space and anything.
  if (spec.endsWith(":*")) {
    const prefix = spec.slice(0, -2);
    return cmd === prefix || cmd.startsWith(prefix + " ");
  }
  return globToRegExp(spec).test(cmd);
}

function matchesPathSpec(spec: string, target: string, cwd: string): boolean {
  const abs = path.resolve(cwd, target);
  const rel = path.relative(cwd, abs);
  const s = spec.replace(/^\.\//, "");
  const re = globToRegExp(s);
  return re.test(rel) || re.test(abs) || (re.test(path.basename(abs)) && !s.includes("/"));
}

const bare = (r: ParsedRule) => r.spec === undefined || r.spec === "*";

/**
 * Does any rule in `list` match the call?
 *  - mode "any": one matching rule is enough (used for deny and ask).
 *    Commands inside substitutions count as segments, so `x $(rm -rf y)` still matches a deny rule.
 *  - mode "all": for compound bash commands every segment must match a rule (used for allow),
 *    commands with substitutions never match, and a segment that redirects into a file only
 *    matches a rule that itself contains `>`.
 */
export function listMatches(list: readonly string[], call: ToolCall, mode: "any" | "all"): boolean {
  const cat = category(call.toolName);
  const target = targetOf(call);
  const relevant = list
    .map(parseRule)
    .filter((r): r is ParsedRule => !!r && (r.tool === cat || r.tool.toLowerCase() === call.toolName));

  if (cat === "Bash") {
    if (mode === "all") {
      const segments = splitCommand(target);
      if (!segments) return false;
      const allows = (r: ParsedRule, seg: string) =>
        bare(r) || (matchesBashSpec(r.spec!, seg) && (!writesFileByRedirect(seg) || r.spec!.includes(">")));
      return segments.every((seg) => relevant.some((r) => allows(r, seg)));
    }
    const segMatches = (seg: string) => relevant.some((r) => bare(r) || matchesBashSpec(r.spec!, seg));
    return splitCommandLoose(target).some(segMatches) || relevant.some((r) => !bare(r) && matchesBashSpec(r.spec!, target));
  }
  // Allow rules are matched against where the path really points; deny/ask rules against that
  // or the path as written, so a symlink can neither earn an allow nor dodge a deny.
  const real = { target: realPath(path.resolve(call.cwd, target)), cwd: realPath(call.cwd) };
  const views = mode === "all" ? [real] : [{ target, cwd: call.cwd }, real];
  return relevant.some((r) => bare(r) || views.some((v) => matchesPathSpec(r.spec!, v.target, v.cwd)));
}

/**
 * The rule saved when a user picks "always allow" (or "don't ask again") for this call.
 * File rules name the exact real path: a bare `Edit`/`Read` would match every file on disk.
 */
export function ruleForCall(call: ToolCall): string {
  const cat = category(call.toolName);
  if (cat === "Bash") return `Bash(${targetOf(call)})`;
  if (cat === "Edit" || cat === "Read") return `${cat}(${realPath(path.resolve(call.cwd, targetOf(call)))})`;
  return call.toolName;
}
