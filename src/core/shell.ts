/**
 * Conservative shell-command analysis. Nothing here executes anything; it only decides whether a
 * command string is safe to reason about and whether it is read-only.
 */

/** &&, ||, ;, |, newline, and a lone & (backgrounding). `2>&1` and `&>file` are not separators. */
const SEGMENT_SPLIT = /&&|\|\||;|\||\n|(?<![>&])&(?![>&])/;

/** Returns undefined when the command contains substitutions we cannot reason about. */
export function splitCommand(cmd: string): string[] | undefined {
  if (/\$\(|`|<\(|>\(/.test(cmd)) return undefined;
  return cmd
    .split(SEGMENT_SPLIT)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Every command a string could run, including those inside `$(…)`, backticks and `<(…)`/`>(…)`.
 * Over-approximates on purpose: used only to decide whether deny/ask rules match, never to allow.
 */
export function splitCommandLoose(cmd: string): string[] {
  return cmd
    .replace(/\$\(|<\(|>\(|`|\)/g, "\n")
    .split(SEGMENT_SPLIT)
    .map((s) => s.trim())
    .filter(Boolean);
}

const SAFE_BASH: readonly RegExp[] = [
  // Not `env`: `env <cmd>` runs any command.
  /^(ls|pwd|cat|head|tail|wc|file|stat|du|df|tree|which|whoami|echo|printf|date|uname|realpath|basename|dirname)(\s|$)/,
  /^(grep|rg|ag)(\s|$)/,
  /^find(\s|$)(?!.*-(exec|execdir|delete|ok|okdir|fprint0?|fprintf|fls)\b)/,
  /^git\s+(status|log|diff|show|rev-parse|ls-files|blame|describe|config\s+--get)(\s|$)/,
  // branch/tag/remote also create, delete and rename: only their listing forms, see isGitListing.
  /^git\s+(branch|tag|remote)(\s|$)/,
  /^(npm|pnpm|yarn)\s+(ls|list|view|outdated)(\s|$)/,
  /^(node|python3?|tsc)\s+(-v|--version)$/,
];

/** Arguments that make an otherwise read-only command write files or run programs. */
const UNSAFE_ARGS: readonly RegExp[] = [
  /^git\s+(diff|log|show)\s.*--output(=|\s|$)/, // writes the diff to a file
  /^rg\s.*--pre(=|\s|$)/, // runs a preprocessor program on every file
  /^tree\s(.*\s)?-o(\s|$)/, // writes the listing to a file
];

const GIT_BRANCH_LIST =
  /^(-a|-r|-v|-vv|-l|--all|--remotes|--verbose|--list|--show-current|--merged|--no-merged|--contains|--no-contains|--no-color|--no-column|--ignore-case|--no-abbrev|--(sort|format|color|column|abbrev)=\S+)$/;
const GIT_TAG_LIST =
  /^(-l|--list|-n\d*|--contains|--no-contains|--merged|--no-merged|--points-at|--no-color|--no-column|--ignore-case|--(sort|format|color|column)=\S+)$/;

/** `git branch|tag|remote` only in forms that list; positional arguments are patterns only with `-l`/`--list`. */
function isGitListing(segment: string): boolean {
  const m = /^git\s+(branch|tag|remote)(?:\s+(.*))?$/.exec(segment);
  if (!m) return true;
  const args = (m[2] ?? "").split(/\s+/).filter(Boolean);
  if (m[1] === "remote") {
    return args.every((a) => a === "-v" || a === "--verbose") || ((args[0] === "show" || args[0] === "get-url") && !args.slice(1).some((a) => a.startsWith("-") && a !== "-n"));
  }
  const flags = m[1] === "branch" ? GIT_BRANCH_LIST : GIT_TAG_LIST;
  const listing = args.includes("-l") || args.includes("--list");
  return args.every((a) => flags.test(a) || (listing && !a.startsWith("-")));
}

/** Whether a command segment writes to a file through a redirection (harmless ones like 2>&1 excluded). */
export function writesFileByRedirect(segment: string): boolean {
  return />/.test(stripSafeRedirects(segment));
}

/** Remove harmless redirections (2>&1, >&2, 2>/dev/null, &>/dev/null) so they do not look like file writes. */
export function stripSafeRedirects(cmd: string): string {
  return cmd
    .replace(/&>>?\s*\/dev\/null/g, " ")
    .replace(/\d*>>?\s*\/dev\/null/g, " ")
    .replace(/\d*>&\d+/g, " ");
}

export function isReadOnlyBash(cmd: string): boolean {
  const cleaned = stripSafeRedirects(cmd);
  if (/>|\btee\b|\bsed\s+(-\w*i|--in-place)|\bsudo\b/.test(cleaned)) return false;
  const segments = splitCommand(cleaned);
  return (
    !!segments &&
    segments.length > 0 &&
    segments.every((s) => SAFE_BASH.some((re) => re.test(s)) && !UNSAFE_ARGS.some((re) => re.test(s)) && isGitListing(s))
  );
}
