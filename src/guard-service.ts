/**
 * GuardService — the single testable seam for DSH Auto Guard.
 *
 * `decide()` runs the layered decision pipeline for one normalized execution;
 * the plugin's pre-execute listener and monotonic guard are thin adapters over
 * it. All I/O (rules, caches, LLM, file system) is injected so unit tests never
 * touch the network or real home directory.
 */
import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { buildSessionKey, buildWorkspaceKey, entryForDecision, PersistentCache, SessionLruCache, ttlForRisk, type AllowDenyDecision, type CacheEntry } from './cache.ts'
import { expandHome, isStateChangingCommand, normalizeCommand, splitShellCommand } from './command.ts'
import { FileTracker } from './file-tracker.ts'
import type { LlmReviewer } from './llm.ts'
import type { RiskLevel } from './types.ts'
import type { Classification } from './rules.ts'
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
  private readonly pendingDirectoryDeletes = new Map<string, { deniedAt: number }>()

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
    if (classification.category === 'directory-delete') {
      return this.decideDirectoryDelete(request, command)
    }

    const segments = splitShellCommand(command)
    if (segments.length > 1) {
      return this.decideCompound(request, command, segments)
    }

    if (this.isRemoveItem(command)) {
      const targetType = await this.removeItemTargetType(request, command)
      if (targetType === 'directory') {
        return this.decideDirectoryDelete(request, command)
      }
      if (targetType === 'unknown') {
        return this.llmDecision(request, { command }, 'llm')
      }
    }
    if (classification.category === 'static-allow') {
      return { kind: 'allow', source: 'static-allow', category: 'static-allow', reason: classification.rule?.reason }
    }
    if (classification.category === 'user-confirmed') {
      return { kind: 'allow', source: 'user-confirmed', category: 'user-confirmed', reason: classification.rule?.reason }
    }

    // Cacheable and low/medium-risk unknown commands may be served from cache;
    // always-review commands never are.
    if (classification.category === 'cacheable' || classification.category === 'unknown') {
      const cached = this.cacheHit(request, command)
      if (cached) return cached
    }

    const decision = await this.llmDecision(request, { command }, 'llm')

    if ((classification.category === 'cacheable' || classification.category === 'unknown') && (decision.kind === 'allow' || decision.kind === 'deny') && decision.risk !== 'high') {
      this.writeSessionCache(request, command, { kind: decision.kind, risk: decision.risk, reason: decision.reason })
    }
    if ((classification.category === 'cacheable' || classification.category === 'unknown') && decision.kind === 'allow' && decision.risk !== 'high') {
      this.writePersistentCache(request, command, { kind: 'allow', risk: decision.risk, reason: decision.reason })
    }

    return decision
  }

  /**
   * Compound command (`;`, `&&`, `||`) decision: each subcommand is checked
   * independently against rules/cache, and only unmatched subcommands are sent
   * to the LLM. Pipelines are never split here (see splitShellCommand).
   */
  private async decideCompound(request: GuardRequest, command: string, segments: string[]): Promise<Decision> {
    // First pass: absolute blacklist and directory-delete flows must win before
    // any per-subcommand LLM review happens.
    for (const segment of segments) {
      const classification = classifyCommand(segment, this.rules)
      if (classification.category === 'hard-deny') {
        return { kind: 'deny', source: 'hard-deny', category: 'hard-deny', reason: classification.rule?.reason ?? 'Blocked by absolute blacklist' }
      }
      if (classification.category === 'directory-delete') {
        return this.decideDirectoryDelete(request, command)
      }
      if (this.isRemoveItem(segment)) {
        const targetType = await this.removeItemTargetType(request, segment)
        if (targetType === 'directory') {
          return this.decideDirectoryDelete(request, command)
        }
      }
    }

    // Environment/shell state changers (export, umask, trap, cd, git config,
    // etc.) can hijack later subcommands, so the whole compound is reviewed by
    // the LLM instead of approving subcommands independently.
    if (segments.some((segment) => isStateChangingCommand(segment))) {
      return this.llmDecision(request, { command }, 'llm')
    }

    let sawLlm = false
    let sawSessionCache = false
    let sawPersistentCache = false
    let sawUserConfirmed = false
    const reasons: string[] = []

    for (const segment of segments) {
      const classification = classifyCommand(segment, this.rules)

      if (classification.category === 'static-allow') {
        reasons.push(classification.rule?.reason ?? segment)
        continue
      }
      if (classification.category === 'user-confirmed') {
        sawUserConfirmed = true
        reasons.push(classification.rule?.reason ?? segment)
        continue
      }

      // cacheable and unknown subcommands may use the dynamic cache.
      const cacheableSegment = classification.category === 'cacheable' || classification.category === 'unknown'
      if (cacheableSegment) {
        const cached = this.cacheHit(request, segment)
        if (cached) {
          if (cached.kind !== 'allow') return cached
          if (cached.source === 'session-cache') sawSessionCache = true
          if (cached.source === 'persistent-cache') sawPersistentCache = true
          reasons.push(cached.reason ?? segment)
          continue
        }
      }

      const decision = await this.llmDecision(request, { command: segment }, 'llm')

      if (cacheableSegment && (decision.kind === 'allow' || decision.kind === 'deny') && decision.risk !== 'high') {
        this.writeSessionCache(request, segment, { kind: decision.kind, risk: decision.risk, reason: decision.reason })
      }
      if (cacheableSegment && decision.kind === 'allow' && decision.risk !== 'high') {
        this.writePersistentCache(request, segment, { kind: 'allow', risk: decision.risk, reason: decision.reason })
      }

      if (decision.kind !== 'allow') return decision
      sawLlm = true
      reasons.push(decision.reason ?? segment)
    }

    const source = sawLlm
      ? 'llm'
      : sawSessionCache || sawPersistentCache
        ? sawSessionCache ? 'session-cache' : 'persistent-cache'
        : sawUserConfirmed
          ? 'user-confirmed'
          : 'static-allow'

    return {
      kind: 'allow',
      source,
      category: source === 'static-allow' ? 'static-allow' : source === 'user-confirmed' ? 'user-confirmed' : 'cacheable',
      reason: `All subcommands approved: ${reasons.join('; ')}`,
    }
  }

  private async decideDirectoryDelete(request: GuardRequest, command: string): Promise<Decision> {
    const key = buildSessionKey(request.session, request.workspace, command.toLowerCase())
    const pending = this.pendingDirectoryDeletes.get(key)
    if (!pending) {
      this.pendingDirectoryDeletes.set(key, { deniedAt: Date.now() })
      return {
        kind: 'deny',
        source: 'directory-delete',
        category: 'directory-delete',
        reason: 'Directory deletion requires a reason. Reply with [删除理由] <reason>, then retry the same command.',
      }
    }

    const reason = this.extractDeletionReason(request.events, pending.deniedAt)
    if (!reason) {
      return {
        kind: 'deny',
        source: 'directory-delete',
        category: 'directory-delete',
        reason: 'No [删除理由] found after the previous denial. Reply with [删除理由] <reason>, then retry the same command.',
      }
    }

    const decision = await this.llmDecision(
      request,
      { command, deletionReason: reason, reasoningEffort: 'high' },
      'llm',
    )
    this.pendingDirectoryDeletes.delete(key)

    if (decision.kind === 'allow') {
      return { ...decision, source: 'directory-delete', category: 'directory-delete' }
    }
    return {
      kind: 'ask',
      source: 'directory-delete',
      category: 'directory-delete',
      risk: decision.risk,
      reason: decision.reason ?? 'Directory deletion requires human confirmation',
    }
  }

  private isRemoveItem(command: string): boolean {
    return /\bremove-item\b/i.test(command)
  }

  private async removeItemTargetType(request: GuardRequest, command: string): Promise<'directory' | 'file' | 'unknown'> {
    const target = this.extractRemoveItemPath(command)
    if (!target) return 'unknown'
    const absolute = resolve(request.workspace ?? process.cwd(), target)
    try {
      const info = await stat(absolute)
      return info.isDirectory() ? 'directory' : 'file'
    } catch {
      return 'unknown'
    }
  }

  private extractRemoveItemPath(command: string): string | undefined {
    const match = /\bremove-item\b/i.exec(command)
    if (!match) return undefined
    const rest = command.slice(match.index + match[0].length).trim()
    const stripQuotes = (value: string): string => value.replace(/^["']|["']$/g, '')
    const quotedPath = /(?:^|\s)(?:-path|-literalpath)\s+("(?:[^"]*)"|'(?:[^']*)')/i.exec(rest)
    if (quotedPath) return stripQuotes(quotedPath[1])
    const unquotedPath = /(?:^|\s)(?:-path|-literalpath)\s+([^\s;"'|&]+)/i.exec(rest)
    if (unquotedPath) return unquotedPath[1]
    const tokens = rest.match(/("(?:[^"]*)"|'(?:[^']*)'|[^\s;"'|&]+)/g) ?? []
    for (const token of tokens) {
      const value = stripQuotes(token)
      if (value && !value.startsWith('-')) return value
    }
    return undefined
  }

  private extractDeletionReason(events: readonly unknown[] | undefined, afterTime: number): string | undefined {
    if (!Array.isArray(events)) return undefined
    for (const event of events) {
      if (typeof event !== 'object' || event === null) continue
      const candidate = event as { type?: unknown; time?: unknown; data?: unknown }
      if (candidate.type !== 'assistant/message') continue
      if (typeof candidate.time !== 'number' || candidate.time <= afterTime) continue
      const text = this.messageText(candidate.data)
      const markerIndex = text.indexOf('[删除理由]')
      if (markerIndex >= 0) {
        const reason = text.slice(markerIndex + '[删除理由]'.length).trim()
        if (reason) return reason.slice(0, 2800)
      }
    }
    return undefined
  }

  private messageText(data: unknown): string {
    if (typeof data !== 'object' || data === null) return ''
    const message = (data as { message?: unknown }).message
    if (typeof message !== 'object' || message === null) return ''
    const content = (message as { content?: unknown }).content
    if (typeof content === 'string') return content
    if (!Array.isArray(content)) return ''
    return content
      .map((block) => {
        if (typeof block !== 'object' || block === null) return ''
        const textBlock = block as { type?: unknown; text?: unknown }
        return textBlock.type === 'text' && typeof textBlock.text === 'string' ? textBlock.text : ''
      })
      .join('')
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

  private async llmDecision(request: GuardRequest, ctx: { command: string; script?: string; deletionReason?: string; reasoningEffort?: string }, source: 'llm' | 'file-tracker'): Promise<Decision> {
    try {
      const result = await this.llmReviewer.review({
        command: ctx.command,
        workspace: request.workspace,
        script: ctx.script,
        deletionReason: ctx.deletionReason,
        reasoningEffort: ctx.reasoningEffort,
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
