/**
 * Notification text builder. Pure so it can be tested without DSH runtime.
 */
import type { Decision } from './types.ts'

/** Build the user-visible text for a guard decision (never includes script content). */
export function notificationText(decision: Decision): string {
  const label = decision.kind === 'allow' ? '✅ 放行' : decision.kind === 'deny' ? '⛔ 拦截' : '❓ 询问'
  const risk = decision.risk ? ` (risk: ${decision.risk})` : ''
  const reason = decision.reason ? `: ${decision.reason}` : ''
  return `[Auto Guard] ${label}${risk}${reason}`
}
