# Changelog

## Unreleased

Security fixes:

- Deny and ask rules now also match commands inside `$(…)`, backticks, `<(…)` and `>(…)`. Before, `rm -rf build $(true)` escaped a `Bash(rm -rf:*)` deny rule, also in bypass mode.
- Plan mode: `env` is no longer read-only (`env <cmd>` ran any command). `git branch`, `git tag` and `git remote` are read-only only in their listing forms. `git diff|log|show --output`, `rg --pre`, `find -fprint/-fprintf/-fls` and `tree -o` are no longer treated as read-only.
- "Always allow" and "don't ask again" for a file save the exact path (`Edit(/abs/path)`) instead of a bare `Edit` or `Read` rule that matched every file on disk.
- Edits inside `.git/` and `.pi/` always ask, so `acceptEdits` can't rewrite git hooks or this extension's own rules.
- A project's `.pi/permissions.json` only adds `deny` and `ask` rules unless Pi trusts the project (`ctx.isProjectTrusted()`); its `allow`, `defaultMode` and `plansDir` are ignored otherwise.
- Allow rules no longer cover a command that redirects into a file, unless the rule itself contains `>`.
- Path checks resolve symlinks, including dangling links. Before, a symlink in the project (which a cloned repo can ship) let acceptEdits write outside the project or into `.git/hooks`, let reads outside the project through without asking, and got around deny rules such as `Read(.env*)`.

## 0.1.0

- Four permission modes: manual, accept edits, plan, bypass; cycle with `Ctrl+Alt+M` (or `Shift+Tab` once Pi's thinking-level key is remapped), `/mode`, `/plan` or `--permission-mode`.
- Claude Code–style `allow` / `ask` / `deny` rules with `Bash(...)`, `Edit(...)`, `Read(...)` patterns, global and per-project settings, and "always allow in this project".
- Compound shell commands are split; allow rules need every part to match; substitutions are never auto-allowed.
- Plan mode: hidden five-phase instructions, read-only tool set, fixed plan template with format validation, and the `exit_plan_mode` approval tool.
- Scrollable markdown plan review with approve / edit / keep-planning choices; approved plans are saved under `~/.pi/agent/plans/` by default, configurable with `plansDir`.
- `ask_user_question` tool: multiple-choice questions with free-text "Other" and multi-select, available in every mode.
- Mode is persisted in the session and restored on `/resume`.
- `/permissions` command to inspect the active rules.
