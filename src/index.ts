/**
 * DSH Auto Guard plugin entry.
 *
 * Mounts:
 *  - a `tools/pre-execute` listener that routes bash/pwsh through the guard
 *    service and write/edit/read through the sensitive-path gate;
 *  - a monotonic `ctx.tools.guard()` for the absolute blacklist (final deny);
 *  - optional user-visible decision notifications;
 *  - an experimental SQLite audit log;
 *  - DSH settings namespace wiring.
 *
 * Enable/disable is the conversation permission preset: selecting the
 * `auto-guard` preset in the chat bar turns the guard on, any other preset
 * turns it off. All other control lives in the DSH settings page.
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { PreToolDecision, ToolExecution, ToolGuard } from '@deepseek-ai/dsh-tools'
import { toGuardRequest, type ExecutionLike } from './adapter.ts'
import { createContextNotice, createPageNoticeEvents, notifyRoute } from './notify-policy.ts'
import { PersistentCache, SessionLruCache } from './cache.ts'
import { DshLlmReviewer } from './llm.ts'
import { FileTracker } from './file-tracker.ts'
import { GuardService, prepareDeletionMarker } from './guard-service.ts'
import { HistoryStore } from './history.ts'
import { generateLearnedRules, loadLearnedRules, restoreLearnedRules, writeLearnedRules, type LearnedRulesFile } from './learned-rules.ts'
import { TemplateCache } from './template-cache.ts'
import { loadAnalyzeState, shouldRunAutoAnalysis, updateLastAnalysis } from './analyze-state.ts'
import { classifyCommand, loadRules } from './rules.ts'
import { expandHome } from './command.ts'
import { installGuardSettings, loadConfig } from './config.ts'
import { AuditStore } from './audit.ts'
import type { Decision, GuardConfig, GuardRequest, RulesFile } from './types.ts'

export const name = 'dsh-auto-guard'
export const inject = ['tools', 'permissionPresets']

interface GuardState {
  config: GuardConfig
  rules: RulesFile
  service: GuardService
  audit: AuditStore
  history?: HistoryStore
  learned: LearnedRulesFile
  templateCache: TemplateCache
}

function createState(
  ctx: Context,
  patchConfig: Partial<GuardConfig>,
  config: GuardConfig,
  settings: ReturnType<typeof installGuardSettings>,
): GuardState {
  settings.syncFromSettings()
  const rules = loadRules(expandHome(config.rulesPath), expandHome(config.defaultRulesPath))
  const sessionCache = new SessionLruCache(config.sessionCacheSize)
  const persistentCache = new PersistentCache(expandHome(config.cachePath))
  const llmReviewer = new DshLlmReviewer(ctx, config)
  const fileTracker = new FileTracker(config.fileTrackerWindowSec * 1000)
  const audit = new AuditStore(expandHome(config.auditDbPath), config.auditPassword)
  const history = new HistoryStore({ dbPath: config.auditDbPath, password: config.auditPassword, days: config.historyDays })
  const learned = loadLearnedRules(config.learnedRulesPath, [...rules.hardDeny, ...rules.alwaysReview, ...rules.directoryDelete])
  const templateCache = new TemplateCache()
  templateCache.setCacheablePatterns(learned.cacheable)
  const service = new GuardService({
    config,
    rules,
    sessionCache,
    persistentCache,
    llmReviewer,
    fileTracker,
    historyStore: history,
    templateCache,
  })
  return { config, rules, service, audit, history, learned, templateCache }
}

/** Run a learned-rule analysis and overwrite learned-rules.json. */
function runLearnedAnalysis(state: GuardState): { ok: boolean; message: string } {
  if (!state.config.examineEnabled) {
    return { ok: false, message: '请先开启审查日志（examineEnabled）再分析' }
  }
  if (!state.config.auditPassword) {
    return { ok: false, message: '请先设置审计密码（auditPassword）' }
  }
  const rules = generateLearnedRules(state.audit.list(), {
    days: state.config.historyDays,
    cacheableMinTotal: state.config.learnedCacheableMinTotal,
    cacheableMinLlm: 1,
    sensitivePaths: state.rules.sensitivePaths,
    excludedRules: [...state.rules.hardDeny, ...state.rules.alwaysReview, ...state.rules.directoryDelete],
  })
  writeLearnedRules(state.config.learnedRulesPath, state.config.learnedBackupPath, rules)
  state.learned = rules
  state.templateCache.setCacheablePatterns(rules.cacheable)
  updateLastAnalysis(state.config.analyzeStatePath)
  return { ok: true, message: `学习规则分析完成：cacheable ${rules.cacheable.length}` }
}

/** Remote service exposed to the settings page via Typert Remote. */
function createAutoGuardRemote(state: GuardState): Record<string, unknown> {
  const service = {
    analyzeNow(): { ok: boolean; message: string } {
      return runLearnedAnalysis(state)
    },
    listRules(): LearnedRulesFile {
      return state.learned
    },
    rollback(): { ok: boolean; message: string } {
      if (!restoreLearnedRules(state.config.learnedRulesPath, state.config.learnedBackupPath)) {
        return { ok: false, message: '没有可恢复的 backup' }
      }
      state.learned = loadLearnedRules(state.config.learnedRulesPath, [...state.rules.hardDeny, ...state.rules.alwaysReview, ...state.rules.directoryDelete])
      state.templateCache.setCacheablePatterns(state.learned.cacheable)
      return { ok: true, message: '已从 backup 恢复学习规则' }
    },
    status(): Record<string, unknown> {
      const stateFile = loadAnalyzeState(state.config.analyzeStatePath)
      return {
        examineEnabled: state.config.examineEnabled,
        historyEnabled: state.config.historyEnabled,
        autoAnalyzeEnabled: state.config.autoAnalyzeEnabled,
        lastAnalysisAt: stateFile.lastAnalysisAt ?? null,
        cacheableCount: state.learned.cacheable.length,
      }
    },
    clearOld(): { removed: number } {
      return { removed: state.audit.clearOld(30) }
    },
    clearAll(): { ok: boolean } {
      state.audit.clearAll()
      return { ok: true }
    },
    stats(): Record<string, unknown> {
      return { ...state.service.stats }
    },
  }
  Object.defineProperty(service, 'typertRemote', {
    configurable: false,
    enumerable: false,
    writable: false,
    value: { service, serviceKey: 'autoGuard', namespace: 'autoGuard' },
  })
  return service
}

export function apply(ctx: Context, patchConfig: Partial<GuardConfig> = {}): void {
  const config = loadConfig(undefined, patchConfig)
  const settings = installGuardSettings(ctx, config, patchConfig)
  const state = createState(ctx, patchConfig, config, settings)
  ctx.provide('autoGuard', createAutoGuardRemote(state))

  /** Write one audit record when the experimental audit log is enabled. */
  function recordAudit(request: GuardRequest, decision: Decision, finalAction: 'allow' | 'block' | undefined): void {
    if (!state.config.examineEnabled) return
    if (request.tool !== 'bash' && request.tool !== 'pwsh') return
    if (typeof request.command !== 'string') return
    const rulePattern = classifyCommand(request.command, state.rules).rule?.pattern
    state.audit.insert({
      sessionId: request.session,
      workspace: request.workspace,
      source: 'tool_call',
      tool: request.tool,
      command: request.command,
      decision,
      finalAction,
      rulePattern,
    })
  }

  const permissionPresets = ctx.get('permissionPresets') as
    | {
        current(events: readonly unknown[]): string
      }
    | undefined

  /** Only sessions on the Auto Guard preset are intercepted. */
  function activeFor(exec: ToolExecution): boolean {
    if (!permissionPresets || !exec.agent?.session) return true
    try {
      return permissionPresets.current(exec.agent.session.events as unknown[]) === 'auto-guard'
    } catch {
      // Unknown service shape: keep enforcing to stay fail-safe.
      return true
    }
  }

  function notify(exec: ToolExecution, decision: Decision): void {
    if (!exec.agent) return
    const isRuleAllow = decision.source === 'static-allow' || decision.source === 'user-confirmed'
    if (decision.source === 'session-cache' || decision.source === 'persistent-cache' || decision.source === 'history' || decision.source === 'learned') {
      if (!state.config.notifyCacheHit) return
    } else if (decision.source === 'llm' || decision.source === 'file-tracker' || decision.source === 'directory-delete') {
      if (!state.config.notifyLlmDecision) return
    } else if (!isRuleAllow) {
      return
    }
    let route = notifyRoute(decision, state.config)
    // Rule-based allows are always UI-only; they never enter the model context.
    if (isRuleAllow && route === 'context') route = 'page'
    if (route === 'off') return

    if (route === 'context') {
      const message = createContextNotice(decision) as unknown as Parameters<typeof exec.agent.inject>[0]
      try {
        exec.agent.inject?.(message)
      } catch {
        // Notification is best-effort; never fail the tool call because of it.
      }
      return
    }

    const commandId = `auto-guard-${randomUUID()}`
    const events = createPageNoticeEvents(decision, commandId)
    const session = exec.agent.session as unknown as { append(type: string, data: unknown): unknown } | undefined
    try {
      session?.append('command/run', events.run)
      session?.append('command/done', events.done)
    } catch {
      // Notification is best-effort; never fail the tool call because of it.
    }
  }

  ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    if (!activeFor(exec)) return next()
    const request = toGuardRequest(exec as ExecutionLike)
    if (!request) return next()

    // Headless directory-delete retries carry `[删除理由] <reason>` in the
    // command; strip it before deciding so the marker never executes.
    const prepared = prepareDeletionMarker(request)
    const decision = await state.service.decide(prepared.request)
    notify(exec, decision)

    // Directory delete, first hit: block once so the AGENT supplies a
    // `[删除理由] <reason>` marker on retry. The agent authors the reason;
    // the LLM reviews it; the human only appears for ask/deny outcomes.
    if (decision.source === 'directory-delete' && decision.needsReason) {
      recordAudit(request, decision, 'block')
      return { kind: 'deny', reason: decision.reason ?? 'Directory deletion requires a reason' }
    }

    if (decision.kind === 'deny' && decision.source === 'directory-delete') {
      // DSH has no plugin-owned confirm dialog; route this through `ask` so
      // the human can still veto-override after an LLM deny/reviewer failure.
      recordAudit(request, decision, undefined)
      const title = decision.reviewerFailed ? '审查器故障，这次删除未过审' : 'LLM 否决了这次删除'
      return { kind: 'ask', reason: `${title}；${decision.reason ?? '审查未通过'}\n仍要执行吗？` }
    }
    if (decision.kind === 'deny') {
      recordAudit(request, decision, 'block')
      return { kind: 'deny', reason: decision.reason ?? 'Denied by DSH Auto Guard' }
    }
    if (decision.kind === 'ask') {
      // DSH core: `ask` is serviced by `ctx.approval` when mounted; without an
      // approval UI it degrades to deny. That is our headless fail-closed path,
      // so no separate `headlessMode` switch is needed.
      recordAudit(request, decision, undefined)
      return { kind: 'ask', reason: decision.reason }
    }

    recordAudit(request, decision, 'allow')
    if (prepared.cleanedCommand !== undefined && (exec.name === 'bash' || exec.name === 'pwsh')) {
      const args = exec.arguments as Record<string, unknown> | null | undefined
      if (args && typeof args === 'object') {
        args.command = prepared.cleanedCommand
      }
    }
    return next()
  })

  const guard: ToolGuard = (exec) => {
    const request = toGuardRequest(exec as ExecutionLike)
    if (!request || !activeFor(exec)) return undefined
    return state.service.guardReason(request)
  }
  ctx.tools.guard(guard)

  // Session-scoped allow/deny memory must never leak into a new session.
  ;(ctx as unknown as { on(event: string, listener: (session: { id: string }) => void): void }).on('session/disposed', (session) => {
    state.service.clearSessionCache(session.id)
  })

  // Automatic learned-rule analysis: best-effort, never blocks session startup.
  ;(ctx as unknown as { on(event: string, listener: (session: { id: string }) => void): void }).on('session/created', () => {
    if (!state.config.autoAnalyzeEnabled || !state.config.examineEnabled) return
    const analysisState = loadAnalyzeState(state.config.analyzeStatePath)
    if (!shouldRunAutoAnalysis(analysisState, state.config.analyzeIntervalDays)) return
    const timer = setTimeout(() => {
      const result = runLearnedAnalysis(state)
      if (!result.ok) {
        console.warn(`[dsh-auto-guard] auto analysis skipped: ${result.message}`)
      } else {
        console.info(`[dsh-auto-guard] ${result.message}`)
      }
    }, 0)
    timer.unref?.()
  })
}
