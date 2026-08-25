/**
 * Core shared types for DSH Auto Guard.
 *
 * These types intentionally have no dependency on DeepSeek Harness internals so
 * the guard service can be unit-tested standalone.
 */

export type DecisionKind = 'allow' | 'deny' | 'ask'

export type RiskLevel = 'low' | 'medium' | 'high'

export type CommandCategory =
  | 'static-allow'
  | 'hard-deny'
  | 'directory-delete'
  | 'user-confirmed'
  | 'cacheable'
  | 'always-review'
  | 'unknown'

export type DecisionSource =
  | 'static-allow'
  | 'hard-deny'
  | 'directory-delete'
  | 'user-confirmed'
  | 'session-cache'
  | 'persistent-cache'
  | 'llm'
  | 'file-tracker'
  | 'sensitive-path'
  | 'history'
  | 'learned'
  | 'passthrough'
  | 'error'

export interface Decision {
  kind: DecisionKind
  /** Present when a risk level applies (cached or LLM-produced). */
  risk?: RiskLevel
  /** Human readable reason shown to the user / model. */
  reason?: string
  source: DecisionSource
  /** True when this decision came from a cache hit. */
  cached?: boolean
  /** The command category responsible for the decision when relevant. */
  category?: CommandCategory
  /** True on the first directory-delete denial, when the agent must supply a `[删除理由]` and retry. */
  needsReason?: boolean
  /** True when the LLM reviewer itself failed (timeout/error) and fail-closed policy produced this decision. */
  reviewerFailed?: boolean
  /** The exact command that produced this decision when it differs from the original request (e.g. a compound subcommand). */
  command?: string
}

export interface PatternRule {
  /** Glob-style pattern (`*` matches any run of characters). Exact when no `*`. */
  pattern: string
  /** Human readable description of why this rule exists. */
  reason?: string
}

export interface StaticAllowGuard {
  /** Glob-style rule pattern that, when matched, is scanned for dangerous flags. */
  when: string
  /** Exact tokens that downgrade a static-allow/user-confirmed hit to LLM review. */
  flags: string[]
  /** Human readable description of why this guard exists. */
  reason?: string
}

export interface RulesFile {
  version: 1
  staticAllow: PatternRule[]
  hardDeny: PatternRule[]
  directoryDelete: PatternRule[]
  userConfirmed: PatternRule[]
  cacheable: PatternRule[]
  alwaysReview: PatternRule[]
  staticAllowGuards: StaticAllowGuard[]
  sensitivePaths: string[]
}

/**
 * A normalized, tool-agnostic execution the guard service can evaluate.
 * The plugin adapts {@link ToolExecution} into this shape before deciding.
 */
export interface GuardRequest {
  /** Tool name: `bash`, `pwsh`, `write`, `edit`, or `read`. */
  tool: string
  /** For bash/pwsh, the full command line. */
  command?: string
  /** For write/edit/read, the target path. */
  filePath?: string
  /** Session identity for session-scoped cache keys. */
  session?: string
  /** Workspace identity for workspace-isolated cache keys. */
  workspace?: string
  /** Content being written for write tool (never sent to LLM; only for tracker detection). */
  content?: string
  /** Optional cancellation signal forwarded to LLM calls. */
  signal?: AbortSignal
  /** Session event log, used only to extract the agent-authored deletion reason. */
  events?: readonly unknown[]
  /** Deletion reason supplied by the interactive UI (or headless marker). */
  deletionReason?: string
}

export interface LlmReviewResult {
  decision: DecisionKind
  risk: RiskLevel
  reason: string
}

/** A reviewable script context produced by the file tracker. */
export interface FileTrackerResult {
  /** Absolute path of the script that was written then executed. */
  scriptPath: string
  /** True when both the write and execute happened inside one command. */
  sameCommand: boolean
  /** Script content when it is safe (non-sensitive, shell text) to send to the LLM. */
  content?: string
  /** True when content was withheld because the path/content looks sensitive. */
  sensitiveContent: boolean
}

export type HeadlessMode = 'deny' | 'allow'

export interface GuardConfig {
  rulesPath: string
  defaultRulesPath: string
  cachePath: string
  /** Optional direct OpenAI-compatible chat completions base URL. Empty = use DSH provider route. */
  apiBase: string
  /** Environment variable holding the review API key. */
  apiKeyEnv: string
  /** Locally stored review API key (plaintext, secret-role in DSH settings). Empty when unset; env var wins. */
  apiKey: string
  /** Non-secret masked display value generated server-side from `apiKey`; never used as auth input. */
  apiKeyMasked: string
  provider: string
  model: string
  reasoningEffort?: string
  fallbackProvider: string
  fallbackModel: string
  timeoutMs: number
  lowRiskTtlDays: number
  mediumRiskTtlDays: number
  onTimeout: 'deny' | 'ask'
  /** Fail-closed policy for ask when no UI is present. */
  headlessMode: HeadlessMode
  notifyCacheHit: boolean
  notifyLlmDecision: boolean
  /** Where allow notifications go: page-only, context, or off. */
  notifyAllow: 'page' | 'context' | 'off'
  /** Where deny notifications go: page-only, context, or off. */
  notifyDeny: 'page' | 'context' | 'off'
  /** Where ask notifications go: page-only, context, or off. */
  notifyAsk: 'page' | 'context' | 'off'
  /** Default decision when the file tracker fires and can't review safely. */
  fileTrackerDefault: 'ask' | 'deny'
  /** Seconds after which a tracked write is considered stale. */
  fileTrackerWindowSec: number
  sessionCacheSize: number
  /** TTL in minutes for always-review commands allowed by the LLM in the current session. */
  alwaysReviewCacheTtlMinutes: number
  /** Experimental audit log switch; default off. */
  examineEnabled: boolean
  /** Local SQLite database path for the audit log. */
  auditDbPath: string
  /** Audit password used to derive the field-encryption key; secret-role in DSH settings. */
  auditPassword: string
  /** Non-secret masked display value generated server-side from `auditPassword`; never used as an auth input. */
  auditPasswordMasked: string
  /** Runtime history layer switch; default off. */
  historyEnabled: boolean
  /** Automatic learned-rule analysis switch; default off. */
  autoAnalyzeEnabled: boolean
  /** History window in days. */
  historyDays: number
  /** Minimum total allow records for a history hit. */
  historyMinTotal: number
  /** Minimum real LLM allow records for a history hit. */
  historyMinLlm: number
  /** Minimum total allow records for a learned cacheable rule. */
  learnedCacheableMinTotal: number
  /** Automatic analysis interval in days. */
  analyzeIntervalDays: number
  /** Learned rules file path. */
  learnedRulesPath: string
  /** Backup path used before overwriting learned rules. */
  learnedBackupPath: string
  /** State file path for the last analysis timestamp. */
  analyzeStatePath: string
  /** Internal marker: legacy config has been imported into DSH settings once. */
  configMigrated?: boolean
}
