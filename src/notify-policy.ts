/**
 * Notification routing policy. Pure so it can be tested without DSH runtime.
 *
 * Decides where a guard decision notification goes based on the decision kind
 * and the `notifyAllow` / `notifyDeny` / `notifyAsk` config, and builds the
 * payloads for each route.
 */
import type { Decision, DecisionKind, GuardConfig } from './types.ts'
import { createNoticeMessage, type NoticeMessage } from './notice-message.ts'

export type NotifyRoute = 'page' | 'context' | 'off'

export interface PageNoticeCommandRun {
  commandId: string
  name: 'auto-guard'
  args: string
  source: { kind: 'user' }
}

export interface PageNoticeCommandDone {
  commandId: string
  kind: 'success'
  text: string
}

export interface PageNoticeEvents {
  run: PageNoticeCommandRun
  done: PageNoticeCommandDone
}

const SOURCE_LABELS: Record<string, string> = {
  'static-allow': '白名单',
  'user-confirmed': '预授权',
  'hard-deny': '黑名单',
  'directory-delete': '删除复核',
  'session-cache': '会话缓存',
  'persistent-cache': '持久缓存',
  llm: 'LLM',
  'file-tracker': '写后执行',
  'sensitive-path': '敏感路径',
  history: '历史',
  learned: '学习规则',
}

const PAGE_LABELS: Record<DecisionKind, string> = {
  allow: '放行',
  deny: '拦截',
  ask: '询问',
}

const CONTEXT_LABELS: Record<DecisionKind, string> = {
  allow: '✅ 放行',
  deny: '⛔ 拦截',
  ask: '❓ 询问',
}

export function sourceLabel(source: Decision['source']): string {
  return SOURCE_LABELS[source] ?? '其他'
}

/** Resolve where a decision notification should go. */
export function notifyRoute(
  decision: Decision,
  config: Pick<GuardConfig, 'notifyAllow' | 'notifyDeny' | 'notifyAsk'>,
): NotifyRoute {
  if (decision.kind === 'allow') return config.notifyAllow
  if (decision.kind === 'deny') return config.notifyDeny
  return config.notifyAsk
}

/** Single-line page text for a page-only notification. */
export function pageNoticeText(decision: Decision): string {
  const parts = ['Auto Guard', PAGE_LABELS[decision.kind]]
  if (decision.risk) parts.push(`risk: ${decision.risk}`)
  parts.push(`来源: ${sourceLabel(decision.source)}`)
  parts.push('未进入上下文')
  return parts.join(' · ')
}

/** Log-only command/run + command/done payloads for a page-only notification. */
export function createPageNoticeEvents(decision: Decision, commandId: string): PageNoticeEvents {
  const text = pageNoticeText(decision)
  return {
    run: {
      commandId,
      name: 'auto-guard',
      args: text,
      source: { kind: 'user' },
    },
    done: {
      commandId,
      kind: 'success',
      text,
    },
  }
}

/** Context-route notice message, preserving the current user-visible text. */
export function createContextNotice(decision: Decision): NoticeMessage {
  const source = decision.source === 'passthrough' || decision.source === 'error' ? '' : ` [${sourceLabel(decision.source)}]`
  const risk = decision.risk ? ` (risk: ${decision.risk})` : ''
  const reason = `: ${decision.reason ?? '由 DSH Auto Guard 决定'}`
  return createNoticeMessage(`${CONTEXT_LABELS[decision.kind]}${source}${risk}${reason}`, `DSH Auto Guard: ${decision.kind} (${decision.source})`)
}
