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
}

export interface PatternRule {
  /** Glob-style pattern (`*` matches any run of characters). Exact when no `*`. */
  pattern: string
  /** Human readable description of why this rule exists. */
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

export interface GuardConfig {
  rulesPath: string
  defaultRulesPath: string
  cachePath: string
  provider: string
  model: string
  reasoningEffort?: string
  fallbackProvider: string
  fallbackModel: string
  timeoutMs: number
  lowRiskTtlDays: number
  mediumRiskTtlDays: number
  onTimeout: 'deny' | 'ask'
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
}
