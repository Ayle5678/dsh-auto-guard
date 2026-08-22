/**
 * DSH Auto Guard plugin entry.
 *
 * Mounts:
 *  - a `tools/pre-execute` listener that routes bash/pwsh through the guard
 *    service and write/edit/read through the sensitive-path gate;
 *  - a monotonic `ctx.tools.guard()` for the absolute blacklist (final deny);
 *  - optional user-visible decision notifications.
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
import { loadRules } from './rules.ts'
import { expandHome } from './command.ts'
import type { Decision, GuardConfig, GuardRequest } from './types.ts'

export const name = 'dsh-auto-guard'
export const inject = ['tools', 'permissionPresets']

const DEFAULT_CONFIG: GuardConfig = {
  rulesPath: '~/.dsh/auto-guard/rules.json',
  defaultRulesPath: '~/.dsh/auto-guard/defaults.json',
  cachePath: '~/.dsh/auto-guard/cache.json',
  provider: 'deepseek',
  model: 'deepseek-v4-flash',
  reasoningEffort: 'off',
  fallbackProvider: 'deepseek-official',
  fallbackModel: 'deepseek-v4-flash',
  timeoutMs: 3000,
  lowRiskTtlDays: 30,
  mediumRiskTtlDays: 7,
  onTimeout: 'deny',
  notifyCacheHit: true,
  notifyLlmDecision: true,
  notifyAllow: 'page',
  notifyDeny: 'context',
  notifyAsk: 'context',
  fileTrackerDefault: 'ask',
  fileTrackerWindowSec: 5,
  sessionCacheSize: 256,
}

/** A minimal structural view of the permission-presets service. */
interface PermissionPresetsLike {
  current(events: readonly unknown[]): string
}

export function apply(ctx: Context, patchConfig: Partial<GuardConfig> = {}): void {
  const config: GuardConfig = { ...DEFAULT_CONFIG, ...patchConfig }
  const rules = loadRules(expandHome(config.rulesPath), expandHome(config.defaultRulesPath))
  const sessionCache = new SessionLruCache(config.sessionCacheSize)
  const persistentCache = new PersistentCache(expandHome(config.cachePath))
  const llmReviewer = new DshLlmReviewer(ctx, config)
  const fileTracker = new FileTracker(config.fileTrackerWindowSec * 1000)
  const service = new GuardService({ config, rules, sessionCache, persistentCache, llmReviewer, fileTracker })

  const permissionPresets = ctx.get('permissionPresets') as PermissionPresetsLike | undefined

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
    if (decision.source === 'session-cache' || decision.source === 'persistent-cache') {
      if (!config.notifyCacheHit) return
    } else if (decision.source === 'llm' || decision.source === 'file-tracker' || decision.source === 'directory-delete') {
      if (!config.notifyLlmDecision) return
    } else {
      return
    }
    const route = notifyRoute(decision, config)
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
    console.log(events.done.text)
  }

  ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    if (!activeFor(exec)) return next()
    const request = toGuardRequest(exec as ExecutionLike)
    if (!request) return next()

    // Headless directory-delete retries carry `[删除理由] <reason>` in the
    // command; strip it before deciding so the marker never executes.
    const prepared = prepareDeletionMarker(request)
    const decision = await service.decide(prepared.request)
    notify(exec, decision)

    // Directory delete, first hit: block once so the AGENT supplies a
    // `[删除理由] <reason>` marker on retry. The agent authors the reason;
    // the LLM reviews it; the human only appears for ask/deny outcomes.
    if (decision.source === 'directory-delete' && decision.needsReason) {
      return { kind: 'deny', reason: decision.reason ?? 'Directory deletion requires a reason' }
    }

    if (decision.kind === 'deny' && decision.source === 'directory-delete') {
      // DSH has no plugin-owned confirm dialog; route this through `ask` so
      // the human can still veto-override after an LLM deny/reviewer failure.
      const title = decision.reviewerFailed ? '审查器故障，这次删除未过审' : 'LLM 否决了这次删除'
      return { kind: 'ask', reason: `${title}；${decision.reason ?? '审查未通过'}\n仍要执行吗？` }
    }
    if (decision.kind === 'deny') {
      return { kind: 'deny', reason: decision.reason ?? 'Denied by DSH Auto Guard' }
    }
    if (decision.kind === 'ask') {
      return { kind: 'ask', reason: decision.reason }
    }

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
    return service.guardReason(request)
  }
  ctx.tools.guard(guard)
}
