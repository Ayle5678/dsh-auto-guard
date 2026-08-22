# dsh-auto-guard

> **中文**: [README.md](README.md)

> A DSH plugin providing a Claude Code Auto Mode-like command approval mechanism: an automatic approval / command guard that adds an LLM safety net on top of full access. Goals: 1. reduce the risk of full-access mode; 2. reduce the anxiety of full-access mode users.

The `Auto Guard` permission preset = `danger-full-access` + `rules` + `LLM` + `ask`. Rules, caches, and a one-shot LLM adjudicator replace most manual approvals.

## Design positioning

- **Full-access based**: the plugin does not restrict filesystem capability; it makes safety decisions on top of `danger-full-access` and tries not to interrupt normal development.
- **Covers most day-to-day development**: read-only commands, builds, tests, etc. pass directly via whitelist / cache.
- **Dangerous commands go to the LLM**: most dangerous or information-leaking commands go through LLM review; directory deletion, state-changing compound commands, pipes, and other high-risk scenarios get dedicated handling.
- **No absolute-safety promise**: the plugin is not a sandbox and cannot rule out a few obscure dangerous commands slipping through; treat it as a "safety net", not a "security boundary".
- **No API keys in the repo**: this project stores no API key / token; LLM calls are injected by the DSH runtime, and sensitive file contents are never sent to the LLM.

## Features

- **Layered adjudication**: File Tracker → absolute blacklist → directory-deletion review → compound command handling → static whitelist → cache → LLM fallback.
- **Static whitelist**: default whitelist + user-confirmed allow rules, matched entries pass directly.
- **Absolute blacklist**: dangerous commands are directly denied, and also registered as a monotic veto via `ctx.tools.guard()`; the LLM cannot override.
- **Smart compound-command handling**:
  - `;`, `&&`, `||` are split into sub-commands; already-whitelisted / already-cached sub-commands pass, only unmatched sub-commands are reviewed;
  - when a state-changing command appears (`export`, `umask`, `trap`, `cd`, `git config`, ...) that alters the environment of subsequent commands, the whole compound command goes to the LLM;
  - `|` pipes are not split; they are reviewed as a whole, but dangerous commands inside a pipe are still caught by the blacklist / directory-deletion / always-review rules.
- **Dynamic whitelist**: `unknown` commands judged `low` / `medium` risk and allowed by the LLM are written to cache; `always-review` categories (dynamic execution, dependency installs, etc.) are reviewed every time and never cached.
- **Directory-deletion review flow**: the agent must provide a `[删除理由]` reason, which is then reviewed by a high-effort LLM; only an `allow` verdict passes, everything else goes to human confirmation.
- **Sensitive-path gate**: `write` / `edit` hitting `.env`, `.ssh`, `/etc/`, etc. directly `ask` without reviewing file contents.
- **Maintainable rules**: default rules live in the user's `.dsh` directory and are directly editable; user overrides are merged layer-by-layer with defaults.
- **Decision visibility**: allow notifications show only on the page, not in the context; deny / ask are injected into the context; all configurable.

## How it works

### Decision flow

```text
Tool call (bash / pwsh / write / edit)
  → File Tracker (write-then-execute detection)
  → Absolute blacklist (hard-deny)
  → Directory-deletion review (directory-delete)
  → Compound command handling
  → Static whitelist (default whitelist + user-confirmed allow rules)
  → Cache (session LRU / cross-session low-risk cache)
  → LLM fallback (allow / deny / ask; ask goes to human confirmation)
```

### Command classification

| Category | Description | Example | Cached |
|---|---|---|---|
| Static whitelist | directly allowed by rules | `ls`, `pwd`, `git status`, `git diff`, `git commit` | no |
| Absolute blacklist | directly denied by rules | `rm -rf /`, `mkfs`, `dd of=/dev/...` | no |
| Directory-deletion review | needs agent reason + high-effort LLM | `rm -rf ./dist`, `cmd /c rd /s /q`, `Remove-Item -Recurse` | no |
| User-confirmed allow rules | user explicitly declares "always allow" | `git push` | no |
| Cacheable | cached with TTL after LLM approval | `npm run build`, `npm test` | yes |
| Always-review | must be LLM-reviewed every time | `Invoke-Expression`, `Start-Process`, `npm install`, `curl \| bash` | no |
| Unclassified | LLM-adjudicated; low/medium risk may be cached after allow | other commands | low/medium risk cacheable |

Risk levels: `low` / `medium` / `high`. `high` risk is never cached.

## Installation

Prerequisites: a DSH environment, Node.js (≥ 22.6, 24 recommended — TS type-stripping is on by default), and pnpm.

Pick any one of the three options (`dsh plugin` forwards its arguments to pnpm and automatically applies `cordis.patch.yml`):

| Option | Command | Notes |
|---|---|---|
| Local path | `dsh plugin --profile web add .` | Run inside the repo; symlinks to the repo, changes take effect immediately — great for development |
| GitHub | `dsh plugin --profile web add github:Ayle5678/dsh-auto-guard` | Install straight from GitHub, no npm publish needed; requires the repo to be pushed to GitHub first |
| npm | `dsh plugin --profile web add dsh-auto-guard` | Requires publishing to npm first (see below); not published yet, so currently unavailable |

After install, `cordis.patch.yml` registers:

- the `dsh-auto-guard` plugin line;
- overrides the `permission` line, keeping `read-only` / `workspace-write` / `danger-full-access` and adding the `auto-guard` preset.

Then select `Auto Guard` in the Web permission picker to enable it (if the Web page was already open, restart DSH / refresh the page after changing config).

Verify the install:

```bash
# confirm the plugin is registered (you should see dsh-auto-guard)
dsh plugin --profile web ls

# after selecting Auto Guard in the Web picker, run a read-only command such as git status;
# if it passes directly with an allow notification, the whitelist path is working.
```

### Publishing (optional, maintainers only)

#### Publish to npm

```bash
npm login
npm publish
```

Install: `dsh plugin --profile web add dsh-auto-guard` (**currently not published to npm — this command is unavailable**)

#### Install from GitHub

If the repo has no remote yet, push it first:

```bash
git remote add origin git@github.com:Ayle5678/dsh-auto-guard.git
git push -u origin main
```

Install: `dsh plugin --profile web add github:Ayle5678/dsh-auto-guard`

#### Updating

```bash
# npm option
dsh plugin --profile web update dsh-auto-guard
# GitHub option (a tag may be pinned, e.g. #v0.1.0)
dsh plugin --profile web add github:Ayle5678/dsh-auto-guard#<tag>
```

> Note: this plugin has no `prepare` script, so GitHub / git installs do not trigger pnpm's build-script blocking (`allowBuilds`).

### Troubleshooting

**`Permission denied (publickey)` or `Connection closed by ... port 22` when installing from GitHub / pushing**

Many networks (especially in China) block GitHub's port 22. Configure SSH to use port 443 instead — edit `~/.ssh/config`:

```text
Host github.com
    HostName ssh.github.com
    User git
    Port 443
    IdentityFile ~/.ssh/id_ed25519
    IdentitiesOnly yes
    AddKeysToAgent yes
    UseKeychain yes
```

Then `ssh -T git@github.com` should print `Hi <username>! You've successfully authenticated...`; retry the install / push.

**Have a key but still get prompted for a passphrase / auth fails**

The private key is encrypted and ssh must decrypt it each time; add it to ssh-agent to avoid re-typing:

```bash
eval "$(ssh-agent -s)"
ssh-add --apple-use-keychain ~/.ssh/id_ed25519   # mac; asks the passphrase once, then keychain remembers it
```

## Configuration

All config keys have defaults; the sample below is the complete set (every field inside `config` is optional). Note: `provider` / `model` must map to an LLM available in the DSH runtime; sensitive contents are never sent to the LLM.

```yaml
- id: dsh-auto-guard
  name: dsh-auto-guard
  config:
    rulesPath:

```yaml
- id: dsh-auto-guard
  name: dsh-auto-guard
  config:
    rulesPath: '~/.dsh/auto-guard/rules.json'
    defaultRulesPath: '~/.dsh/auto-guard/defaults.json'
    cachePath: '~/.dsh/auto-guard/cache.json'
    provider: 'deepseek'
    model: 'deepseek-v4-flash'
    reasoningEffort: 'off'
    fallbackProvider: 'deepseek-official'
    fallbackModel: 'deepseek-v4-flash'
    timeoutMs: 3000
    lowRiskTtlDays: 30
    mediumRiskTtlDays: 7
    onTimeout: 'deny'          # deny | ask
    notifyCacheHit: true
    notifyLlmDecision: true
    notifyAllow: 'page'        # page | context | off
    notifyDeny: 'context'      # page | context | off
    notifyAsk: 'context'       # page | context | off
    fileTrackerDefault: 'ask'  # ask | deny
```

## Rule files

Rules and caches are persisted under `~/.dsh/auto-guard/`:

| File | Purpose |
|---|---|
| `defaults.json` | Copy of the default rules. On first run it is copied from the source `defaults/rules.json`; afterwards the plugin reads this `.dsh` copy, no longer the source. Users may edit it directly. |
| `rules.json` | User override rules. Missing fields are merged from `defaults.json` and written back, without overwriting existing user fields. |
| `cache.json` | Cross-session low-risk cache, isolated per workspace. |

Example — to additionally allow a read-only command, edit `rules.json`:

```json
{
  "version": 1,
  "staticAllow": [
    { "pattern": "git log", "reason": "Read-only git log" }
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

```bash
export PATH=/tmp/evil:$PATH && ls
```

Because `export` is present, the whole command goes to the LLM — it is not let through just because `ls` is whitelisted.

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

The plugin extracts the reason, sends "command + reason" to an LLM with `reasoningEffort: high` for review; only an `allow` passes, everything else goes to human confirmation.

> Note: while this is the design, this flow is not yet fully debugged. In most cases DSH + deepseek cannot complete the agent-explained auto-allow reliably, so directory deletion may require manual confirmation.

## Security boundaries

- The plugin is not a sandbox: the `Auto Guard` preset is `danger-full-access`; the filesystem is not restricted.
- LLM verdicts can be confused by prompt injection, so high-risk commands are never cached and sensitive script contents are not sent to the LLM.
- User-confirmed allow rules are a trust boundary the user declares explicitly; maintain them carefully.
- `|` pipes and compound commands containing state-changing commands are reviewed as a whole, to avoid "each command is safe on its own but dangerous in combination" bypasses.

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
  index.ts           plugin entry (pre-execute + guard + notifications)
  guard-service.ts   core adjudication logic (the only test seam: GuardService.decide)
  rules.ts           rule loading / default copy / command classification
  cache.ts           session LRU + cross-session persistent cache
  llm.ts             DshLlmReviewer (one-shot call + fallback + timeout)
  review-parse.ts    strict JSON parsing (no dependencies)
  file-tracker.ts    cross-command / same-command write-then-execute detection
  sensitive-path.ts  write/edit sensitive-path matching
  command.ts         normalization + compound-command splitting + state-change detection
  adapter.ts         pure adapter: ToolExecution → GuardRequest
  notify-text.ts     notification text (pure functions)
defaults/rules.json  default rule seed
tests/               unit tests
```

## License

MIT
