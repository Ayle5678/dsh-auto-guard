# dsh-auto-guard

> **中文**: [README.md](README.md)

> A DSH plugin providing a Claude Code Auto Mode-like command approval mechanism: an automatic approval / command guard that adds an LLM safety net on top of full access. Goals: 1. reduce the risk of full-access mode; 2. reduce the anxiety of full-access mode users.

The `Auto Guard` permission preset = `danger-full-access` + `ask`. Rules, caches, and a one-shot LLM adjudicator replace most manual approvals.

## Design positioning

- **Full-access based**: the plugin does not restrict filesystem capability; it makes safety decisions on top of `danger-full-access` and tries not to interrupt normal development.
- **Covers most day-to-day development**: read-only commands, builds, tests, etc. pass directly via whitelist / cache.
- **Dangerous commands go to the LLM**: most dangerous or information-leaking commands go through LLM review; directory deletion, state-changing compound commands, pipes, and other high-risk scenarios get dedicated handling.
- **No absolute-safety promise**: the plugin is not a sandbox and cannot rule out a few obscure dangerous commands slipping through; treat it as a "safety net", not a "security boundary".
- **No API keys in the repo**: the repository contains no real API keys; keys may come from an environment variable or a DSH settings secret field (never shown in plaintext in the UI), and sensitive file contents are never sent to the LLM.

## Features

### Safety adjudication

- **Layered adjudication**: File Tracker → absolute blacklist → directory-deletion review → compound command handling → static whitelist (with static-allow guards) → cache → history/learned layer → LLM fallback.
- **Static whitelist**: default whitelist + user-confirmed allow rules, matched entries pass directly; wildcard hits are first checked by `staticAllowGuards` for dangerous flags and downgraded to LLM when matched.
- **Absolute blacklist**: dangerous commands are directly denied, and also registered as a monotonic veto via `ctx.tools.guard()`; the LLM cannot override.
- **Smart compound-command handling**:
  - `;`, `&&`, `||` are split into sub-commands; already-whitelisted / already-cached sub-commands pass, only unmatched sub-commands are reviewed;
  - high-risk state-changing commands (`export`, `alias`, `source`, `exec`, `trap`, `git config`, ...) force the whole compound command to the LLM;
  - low-risk directory navigation (`cd`, `pushd`, `popd`) is allowed without review only when every other sub-command is a plain static-allow command and no dangerous content is embedded (including inside quotes); otherwise the whole compound goes to the LLM;
  - `|` pure pipes are split into leaves for deterministic safety: when every leaf is whitelisted / user-confirmed and has no dangerous flag or sensitive path, the whole pipe passes; if any leaf needs LLM judgment, the whole pipe is sent to the LLM at once.
- **Dynamic whitelist**: `unknown` commands judged `low` / `medium` risk and allowed by the LLM are written to cache; `always-review` categories (dynamic execution, dependency installs, etc.) are cached only in a short-lived session cache after an LLM `allow` (default 30 min); deny/ask are never cached and cross-session caching never happens.
- **Guard Memory**: session-scoped decision memory. After a first deny, the same command is routed back to a human `ask`. With DSH's native one-shot approval, `allowed-once` / `rejected` are asked again on the next occurrence.
- **Directory-deletion review flow**: the agent must provide a `[删除理由]` reason, which is then reviewed once by a low-effort LLM; only an `allow` verdict passes, everything else goes to the same human confirmation path.
- **Sensitive-path gate**: `write` / `edit` hitting `.env`, `.ssh`, `/etc/`, etc. directly `ask` without reviewing file contents.
- **Shell sensitive-path guard**: before static/compound/pipe allows, commands referencing `.env`, `.ssh/`, etc. are automatically downgraded to the LLM — never directly denied, never cached.

### Caching & intelligent optimization

- **History layer**: after exact caches and before the LLM, conservatively allow similar commands based on 60 days of low-risk allow history from this plugin's own audit log (`[历史]`); only writes to the session cache.
- **Learned rules**: offline analysis generates a separate `learned-rules.json` loaded at the lowest priority; hits are labelled `[学习规则]`; template caching makes parameter-varying commands such as `--days 7` / `--days 8` and `--days=1` / `--days=2` avoid repeated LLM calls.
- **Automatic analysis**: on `session/created`, checks the `analyzeIntervalDays` deadline and asynchronously regenerates learned rules; completion is notified on the page, never injected into model context.
- **Guard stats**: in-memory session counters (LLM calls, cache hits, per-layer rule hits, history/learned hits).

### Configuration & UI

- **On/off is the permission preset**: selecting the `auto-guard` preset in the chat bar enables the guard, any other preset disables it, and all configuration lives in the settings page.
- **DSH settings page**: a new “DSH Auto Guard” page in Settings groups config into collapsible sections with per-field explanations; it reads/writes the same `~/.dsh/settings.yaml` source.
- **Settings-page maintenance actions**: the settings page provides “analyze now / list rules / rollback / status / clear audit log / stats” buttons via Typert Remote.
- **Direct review endpoint + API key management**: supports a direct OpenAI-compatible `chat/completions` endpoint via `apiBase`; API keys resolve from environment variable first, then the local secret setting. The settings page manages the endpoint/model/key, and the UI only shows a masked value.
- **Headless fallback**: when no approval UI is available, DSH itself degrades `ask` to deny (fail-closed).
- **Maintainable rules**: default rules live in the user's `.dsh` directory and are directly editable; user overrides are merged layer-by-layer with defaults.
- **Decision visibility**: allow notifications show only on the page, not in the context; rule-based allows (whitelist / user-confirmed) stay page-only even if `notifyAllow` is set to `context`; deny / ask are injected into the context; all configurable.

### Audit & privacy

- **Audit log**: experimental SQLite audit at `~/.dsh/auto-guard/audit.db`, off by default; it records only shell command decisions with redaction, never command output; a password must be set before enabling, and sensitive fields are encrypted; query it with sqlite3.
- **Audit encryption**: field-level AES-GCM encryption for command/reason/workspace etc.; the first time a password is set, existing plaintext rows are migrated and the old DB is backed up.

## How it works

### Decision flow

```text
Tool call (bash / pwsh / write / edit)
  → File Tracker (write-then-execute detection)
  → Absolute blacklist (hard-deny)
  → Directory-deletion review (directory-delete)
  → Compound command handling
  → Static whitelist (default whitelist + user-confirmed allow rules + static-allow guards)
  → Cache (session LRU / cross-session low-risk cache / always-review short session cache)
  → History / learned layer (template cache → learned rules → history layer)
  → LLM fallback (allow / deny / ask; ask goes to human confirmation)
```

### Command classification

| Category | Description | Example | Cached |
|---|---|---|---|
| Static whitelist | directly allowed by rules | `ls`, `pwd`, `git status`, `git diff`, `git commit` | no |
| Absolute blacklist | directly denied by rules | `rm -rf /`, `mkfs`, `dd of=/dev/...` | no |
| Directory-deletion review | needs agent reason + one low-effort LLM review | `rm -rf ./dist`, `cmd /c rd /s /q`, `Remove-Item -Recurse` | no |
| User-confirmed allow rules | user explicitly declares "always allow" | `git push` | no |
| Cacheable | cached with TTL after LLM approval | `npm run build`, `npm test` | yes |
| Always-review | LLM allow is cached only in the short session cache | `Invoke-Expression`, `Start-Process`, `npm install`, `curl \| bash` | allow session cache |
| Unclassified | LLM-adjudicated; low/medium risk may be cached after allow | other commands | low/medium risk cacheable |

Risk levels: `low` / `medium` / `high`. `high` risk is never cached.

## Installation

Prerequisites: a DSH environment, Node.js (≥ 22.6, 24 recommended — TS type-stripping is on by default), and pnpm.

Pick any one of the three options (`dsh plugin` forwards its arguments to pnpm and automatically applies `cordis.patch.yml`):

| Option | Command | Notes |
|---|---|---|
| Local path | `dsh plugin --profile web add .` | Run inside the repo; symlinks to the repo, changes take effect immediately — great for development |
| GitHub | `dsh plugin --profile web add github:<your-github-username>/dsh-auto-guard` | Install straight from GitHub; requires the repo to be pushed to GitHub first |
| npm | `dsh plugin --profile web add dsh-auto-guard` | Install the npm-published package — most concise |

After install, `cordis.patch.yml` registers:

- the `dsh-auto-guard` plugin line;
- overrides the `permission` line, keeping `read-only` / `workspace-write` / `danger-full-access` and adding the `auto-guard` preset.

Then select `Auto Guard` in the Web permission picker to enable it.

### Publishing (optional, maintainers only)

#### Publish to npm

```bash
npm login
npm publish
```

Install: `dsh plugin --profile web add dsh-auto-guard`

#### Install from GitHub

If the repo has no remote yet, push it first:

```bash
git remote add origin git@github.com:<your-github-username>/dsh-auto-guard.git
git push -u origin main
```

Install: `dsh plugin --profile web add github:<your-github-username>/dsh-auto-guard`

#### Updating

```bash
# npm option
dsh plugin --profile web update dsh-auto-guard
# GitHub option (a tag may be pinned, e.g. #v0.1.0)
dsh plugin --profile web add github:<your-github-username>/dsh-auto-guard#<tag>
```

## Configuration

Configuration is primarily stored in the DSH settings system under the `auto-guard:` namespace in `~/.dsh/settings.yaml`. The legacy `~/.dsh/auto-guard/config.json` is migrated once on first startup; after that, `settings.yaml` is the single source. The “DSH Auto Guard” settings page edits all user-facing fields.

```yaml
auto-guard:
  # on/off is the auto-guard permission preset in the chat bar
  apiBase: ''                # direct OpenAI-compatible endpoint; empty = DSH built-in model routing
  apiKeyEnv: DEEPSEEK_API_KEY
  apiKey: ''                 # local secret storage; the UI shows only a masked value
  provider: deepseek-official
  model: deepseek-v4-flash
  reasoningEffort: off
  fallbackProvider: deepseek-official
  fallbackModel: deepseek-v4-flash
  timeoutMs: 15000
  lowRiskTtlDays: 30
  mediumRiskTtlDays: 7
  onTimeout: deny            # deny | ask
  notifyCacheHit: true
  notifyLlmDecision: true
  notifyAllow: page          # page | context | off
  notifyDeny: context        # page | context | off
  notifyAsk: context         # page | context | off
  fileTrackerDefault: ask    # ask | deny
  fileTrackerWindowSec: 5
  sessionCacheSize: 256
  alwaysReviewCacheTtlMinutes: 30
  examineEnabled: false      # audit log switch
  auditPassword: ''          # audit password (secret; required before enabling audit log)
  historyEnabled: false      # runtime history layer switch
  autoAnalyzeEnabled: false  # automatic analysis switch
  historyDays: 60            # history window (days)
  historyMinTotal: 4         # min total allows for a history hit
  historyMinLlm: 1           # min real LLM allows for a history hit
  learnedCacheableMinTotal: 8     # min total allows for learned cacheable
  analyzeIntervalDays: 15    # automatic analysis interval (days)
```

> `rulesPath`, `defaultRulesPath`, `cachePath`, `auditDbPath`, `learnedRulesPath`, `learnedBackupPath`, and `analyzeStatePath` are internal paths under `~/.dsh/auto-guard/`. If the DSH settings service is unavailable, the plugin falls back to reading/writing `config.json`.

## Enable/disable and configuration entry points

All control goes through two places:

1. **On/off**: the permission selector in the chat bar — pick the `Auto Guard` preset to enable (`danger-full-access` + ask), pick any other preset to disable.
2. **Configuration**: Settings sidebar → “DSH Auto Guard” page (endpoint, model, API key, notify routes, file tracker, cache TTLs, audit switch, history/learned rules, maintenance buttons, and stats).

With the audit log enabled, decisions land in `~/.dsh/auto-guard/audit.db`; query it with sqlite3. A password must be set in the settings page before enabling the audit log.

## Rule files

Rules and caches are persisted under `~/.dsh/auto-guard/`:

| File | Purpose |
|---|---|
| `~/.dsh/settings.yaml` | Primary DSH settings store; the `auto-guard:` namespace holds all user-facing config. |
| `config.json` | Legacy/fallback config; migrated once into settings.yaml on first startup, and still used when the settings service is unavailable. |
| `defaults.json` | Copy of the default rules. On first run it is copied from the source `defaults/rules.json`; afterwards the plugin reads this `.dsh` copy. Users may edit it directly; new missing fields are self-healed from the source. |
| `rules.json` | User override rules. Missing fields are merged from `defaults.json` and written back, preserving existing user fields. |
| `cache.json` | Cross-session low-risk cache, isolated per workspace. |
| `audit.db` | Audit log SQLite database (created when `examineEnabled` is on), WAL mode; sensitive fields are encrypted. |
| `learned-rules.json` | Learned rules file; fully overwritten by manual/automatic analysis and loaded at the lowest priority. |
| `learned-rules.backup.json` | Backup of learned rules before overwrite, used for rollback. |
| `analyze-state.json` | Timestamp of the last analysis, used for automatic-analysis deadline checks. |

Example — to additionally allow a read-only command, edit `rules.json`:

```json
{
  "version": 1,
  "staticAllow": [
    { "pattern": "git log", "reason": "Read-only git log" }
  ]
}
```

`staticAllowGuards` is the guard layer before whitelist release. It ships with defaults for `git branch -D`, `git tag -d`, `find -delete/-exec`, `fd -x`, etc.; edit `defaults.json` or `rules.json` to tune it:

```json
{
  "version": 1,
  "staticAllowGuards": [
    { "when": "git branch *", "flags": ["-d", "-D", "--delete"], "reason": "Deleting a branch is destructive" }
  ]
}
```

## Usage examples

### Ordinary compound command

```bash
git status; git branch --show-current; git log --oneline -5
```

After splitting into sub-commands, already-whitelisted / already-cached ones pass; unmatched ones are LLM-reviewed individually and enter the cache once approved.

### State-changing command

High-risk state-changing commands (`export`, `alias`, `source`, `exec`, `trap`, `git config`, ...):

```bash
export PATH=/tmp/evil:$PATH && ls
```

Because `export` is present, the whole command goes to the LLM — it is not let through just because `ls` is whitelisted.

Low-risk directory navigation (`cd`, `pushd`, `popd`):

```bash
cd /tmp && ls
```

This is allowed without review only when every other sub-command is a plain static-allow command and no command substitution / pipe / redirect / dangerous content (including inside quotes) is present; otherwise the whole command goes to the LLM.

### Directory deletion

First execution:

```bash
rm -rf ./dist
```

is denied with the prompt:

```text
Directory deletion requires a reason. Reply with [删除理由] <reason>, then retry the same command.
```

Retry with the reason attached:

```text
[删除理由] 清理构建产物
```

The plugin extracts the reason, sends "command + reason" to an LLM with `reasoningEffort: low` for a single review; only an `allow` passes, everything else goes to human confirmation.

## Security boundaries

- The plugin is not a sandbox: the `Auto Guard` preset is `danger-full-access`; the filesystem is not restricted.
- LLM verdicts can be confused by prompt injection, so high-risk commands are never cached and sensitive script contents are not sent to the LLM.
- User-confirmed allow rules are a trust boundary the user declares explicitly; maintain them carefully.
- `|` pipes are reviewed as a whole; compounds containing high-risk state-changing commands are reviewed as a whole; low-risk directory navigation + all-static-allow compounds are allowed only when no dangerous content is embedded, to avoid "each command is safe on its own but dangerous in combination" bypasses.

## Development

```bash
pnpm install
pnpm typecheck   # tsc --noEmit
pnpm test        # vitest run
pnpm test:single tests/guard-service.spec.ts
```

### Directory layout

```text
src/
  index.ts           plugin entry (pre-execute + guard + notifications + settings namespace)
  guard-service.ts   core adjudication logic (the only test seam: GuardService.decide + stats)
  config.ts          DSH settings namespace registration / legacy config.json migration & fallback
  rules.ts           rule loading / default copy / command classification / static-allow guards
  cache.ts           session LRU + cross-session persistent cache + session cleanup
  llm.ts             DshLlmReviewer (direct OpenAI-compatible endpoint + fallback + timeout + ping + lastReview)
  audit.ts           local SQLite audit log (redaction, WAL, field-level encryption)
  audit-crypto.ts    AES-256-GCM field encryption/decryption
  skeleton.ts        token-level command skeleton (history/learned rules)
  history.ts         runtime history layer
  learned-rules.ts   learned-rule generation/load/backup/rollback
  template-cache.ts  cacheable template cache
  analyze-state.ts   automatic-analysis state read/write
  ask-memory.ts      Guard Memory four-state logic
  review-parse.ts    strict JSON parsing
  file-tracker.ts    cross-command / same-command write-then-execute detection
  sensitive-path.ts  write/edit sensitive-path matching
  command.ts         normalization + compound-command splitting + state-change detection
  adapter.ts         pure adapter: ToolExecution → GuardRequest
  notify-text.ts     notification text (pure functions)
  client.js          DSH settings page / command-line rendering (browser half)
defaults/rules.json  default rule seed
tests/               unit tests
```

## License

MIT
