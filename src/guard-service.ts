/**
 * GuardService — the single testable seam for DSH Auto Guard.
 *
 * `decide()` runs the layered decision pipeline for one normalized execution;
 * the plugin's pre-execute listener and monotonic guard are thin adapters over
 * it. All I/O (rules, caches, LLM, file system) is injected so unit tests never
 * touch the network or real home directory.
 */
import { buildSessionKey, buildWorkspaceKey, entryForDecision, PersistentCache, SessionLruCache, ttlForRisk, type AllowDenyDecision, type CacheEntry } from './cache.ts'
import { expandHome, normalizeCommand } from './command.ts'
import { FileTracker } from './file-tracker.ts'
import type { LlmReviewer } from './llm.ts'
import type { RiskLevel } from './types.ts'
import type { Decision, GuardConfig, GuardRequest, LlmReviewResult } from './types.ts'
import { classifyCommand } from './rules.ts'
import { matchesSensitivePath } from './sensitive-path.ts'

export interface GuardDeps {
  config: GuardConfig
  rules: import('./types.ts').RulesFile
  sessionCache: SessionLruCache
  persistentCache: PersistentCache
  llmReviewer: LlmReviewer
  fileTracker: FileTracker
}

export class GuardService {
  private readonly config: GuardConfig
  private readonly rules: import('./types.ts').RulesFile
  private readonly sessionCache: SessionLruCache
  private readonly persistentCache: PersistentCache
  private readonly llmReviewer: LlmReviewer
  private readonly fileTracker: FileTracker

  constructor(deps: GuardDeps) {
    this.config = deps.config
    this.rules = deps.rules
    this.sessionCache = deps.sessionCache
    this.persistentCache = deps.persistentCache
    this.llmReviewer = deps.llmReviewer
    this.fileTracker = deps.fileTracker
  }

  /**
   * Synchronous monotonic guard: returns a denial reason only for absolute
   * blacklist hits. Safe to call from `ctx.tools.guard()`.
   */
  guardReason(request: GuardRequest): string | undefined {
    if (request.tool !== 'bash' && request.tool !== 'pwsh') return undefined
    if (typeof request.command !== 'string') return undefined
    const classification = classifyCommand(request.command, this.rules)
    if (classification.category === 'hard-deny') {
      return classification.rule?.reason ?? 'Blocked by absolute blacklist'
    }
    return undefined
  }

  /** Session id used in notifications; never sent to the LLM. */
  sessionIdOf(request: GuardRequest): string | undefined {
    return request.session
  }

  /**
   * Full decision pipeline. See the class doc for ordering.
   */
  async decide(request: GuardRequest): Promise<Decision> {
    if (request.tool === 'write' || request.tool === 'edit') {
      return this.decideFile(request)
    }
    if (request.tool === 'bash' || request.tool === 'pwsh') {
      return this.decideShell(request)
    }
    // Tools outside guard scope pass through untouched.
    return { kind: 'allow', source: 'passthrough' }
  }

  private decideFile(request: GuardRequest): Decision {
    const path = expandHome(request.filePath ?? '')
    const sensitive = this.rules.sensitivePaths
    if (path && sensitive.some((pattern) => matchesSensitivePath(path, pattern))) {
      return {
        kind: 'ask',
        source: 'sensitive-path',
        reason: `Path is on the sensitive list, confirmation required: ${path}`,
      }
    }
    return { kind: 'allow', source: 'passthrough' }
  }

  /** Shell decision: file tracker gate is first, then rules, caches, LLM. */
  private async decideShell(request: GuardRequest): Promise<Decision> {
    if (typeof request.command !== 'string') return { kind: 'deny', source: 'error', reason: 'Missing command' }
    const command = normalizeCommand(request.command)

    // File tracker first as a safety override (never bypassed by allowlists).
    const trackerHit = this.fileTracker.evaluate(command)
    if (trackerHit) {
      const materialized = await this.fileTracker.materialize(trackerHit, this.rules.sensitivePaths)
      if (materialized.sensitiveContent || materialized.content === undefined) {
        return this.fileTrackerDefault(materialized.scriptPath)
      }
      return this.llmDecision(request, { command, script: materialized.content }, 'file-tracker')
    }

    const classification = classifyCommand(command, this.rules)

    if (classification.category === 'hard-deny') {
      return { kind: 'deny', source: 'hard-deny', category: 'hard-deny', reason: classification.rule?.reason ?? 'Blocked by absolute blacklist' }
    }
    if (classification.category === 'static-allow') {
      return { kind: 'allow', source: 'static-allow', category: 'static-allow', reason: classification.rule?.reason }
    }
    if (classification.category === 'user-confirmed') {
      return { kind: 'allow', source: 'user-confirmed', category: 'user-confirmed', reason: classification.rule?.reason }
    }

    // Cacheable commands may be served from cache; always-review and unknown never are.
    if (classification.category === 'cacheable') {
      const cached = this.cacheHit(request, command)
      if (cached) return cached
    }

    const decision = await this.llmDecision(request, { command }, 'llm')

    if (classification.category === 'cacheable' && (decision.kind === 'allow' || decision.kind === 'deny') && decision.risk !== 'high') {
      this.writeSessionCache(request, command, { kind: decision.kind, risk: decision.risk, reason: decision.reason })
    }
    if (classification.category === 'cacheable' && decision.kind === 'allow' && decision.risk !== 'high') {
      this.writePersistentCache(request, command, { kind: 'allow', risk: decision.risk, reason: decision.reason })
    }

    return decision
  }

  private cacheHit(request: GuardRequest, command: string): Decision | undefined {
    const sessionKey = buildSessionKey(request.session, request.workspace, command)
    const sessionEntry = this.sessionCache.get(sessionKey)
    if (sessionEntry) return this.fromCache(sessionEntry, 'session-cache')

    const workspaceKey = buildWorkspaceKey(request.workspace, command)
    const persistentEntry = this.persistentCache.get(workspaceKey)
    if (persistentEntry) {
      this.sessionCache.set(sessionKey, persistentEntry)
      return this.fromCache(persistentEntry, 'persistent-cache')
    }
    return undefined
  }

  private fromCache(entry: CacheEntry, source: 'session-cache' | 'persistent-cache'): Decision {
    return {
      kind: entry.decision,
      risk: entry.risk,
      reason: entry.reason,
      source,
      cached: true,
      category: 'cacheable',
    }
  }

  private writeSessionCache(request: GuardRequest, command: string, decision: AllowDenyDecision): void {
    const ttl = ttlForRisk(decision.risk, this.config.lowRiskTtlDays, this.config.mediumRiskTtlDays)
    const entry = entryForDecision(decision, ttl)
    this.sessionCache.set(buildSessionKey(request.session, request.workspace, command), entry)
  }

  private writePersistentCache(request: GuardRequest, command: string, decision: { kind: 'allow'; risk?: RiskLevel; reason?: string }): void {
    const ttl = ttlForRisk(decision.risk, this.config.lowRiskTtlDays, this.config.mediumRiskTtlDays)
    const entry = entryForDecision(decision, ttl)
    this.persistentCache.set(buildWorkspaceKey(request.workspace, command), entry)
    this.persistentCache.save()
  }

  private fileTrackerDefault(scriptPath: string): Decision {
    if (this.config.fileTrackerDefault === 'deny') {
      return { kind: 'deny', source: 'file-tracker', reason: `Write-then-execute detected on sensitive script ${scriptPath}; denied by config` }
    }
    return { kind: 'ask', source: 'file-tracker', reason: `Write-then-execute detected on sensitive script ${scriptPath}; please confirm` }
  }

  private async llmDecision(request: GuardRequest, ctx: { command: string; script?: string }, source: 'llm' | 'file-tracker'): Promise<Decision> {
    try {
      const result = await this.llmReviewer.review({
        command: ctx.command,
        workspace: request.workspace,
        script: ctx.script,
        signal: request.signal,
      })
      return this.fromLlm(result, source)
    } catch {
      return this.failClosed(source)
    }
  }

  private fromLlm(result: LlmReviewResult, source: 'llm' | 'file-tracker'): Decision {
    const reason = result.reason || 'Reviewed by LLM'
    if (result.decision === 'allow') return { kind: 'allow', risk: result.risk, reason, source }
    if (result.decision === 'deny') return { kind: 'deny', risk: result.risk, reason, source }
    return { kind: 'ask', risk: result.risk, reason, source }
  }

  private failClosed(source: 'llm' | 'file-tracker'): Decision {
    if (this.config.onTimeout === 'deny') {
      return { kind: 'deny', source, reason: 'Reviewer failed; denied by fail-closed policy' }
    }
    return { kind: 'ask', source, reason: 'Reviewer failed; asking for confirmation' }
  }
}
