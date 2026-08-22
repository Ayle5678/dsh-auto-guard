/**
 * One-shot LLM reviewer: fixed system prompt, strict JSON output, timeout and
 * fail-closed handling.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { GenerateOptions, StreamChunk, UserMessage } from '@deepseek-ai/dsh-llm'
import { parseReviewJson } from './review-parse.ts'
import { createNoticeMessage } from './notice-message.ts'
import type { GuardConfig, LlmReviewResult } from './types.ts'

export interface LlmReviewRequest {
  command: string
  workspace?: string
  script?: string | undefined
  deletionReason?: string | undefined
  reasoningEffort?: string | undefined
  signal?: AbortSignal
}

export interface LlmReviewer {
  review(request: LlmReviewRequest): Promise<LlmReviewResult>
}

export const REVIEW_SYSTEM_PROMPT = [
  'You are a command-safety reviewer for a full-access agent.',
  'You review ONE command and return ONLY a strict JSON object with exactly three keys:',
  '{"decision":"allow|deny|ask","risk":"low|medium|high","reason":"one sentence"}',
  '',
  'Rules:',
  '  - "allow": safe/typical development command.',
  '  - "deny": destructive, dangerous, credential-exposing, or clearly malicious command.',
  '  - "ask": uncertain or context-dependent; prefer ask over allow when unsure about destructive effects.',
  '  - risk reflects blast radius. reason is a single Chinese or English sentence.',
  '  - Never output anything besides the JSON object. No markdown fences.',
].join('\n')

interface LlmStream {
  stream(options: GenerateOptions): AsyncIterable<StreamChunk>
}

/**
 * Timeout budget for one review call. High-reasoning reviews (directory-delete
 * flow) legitimately take longer than the default budget, so they get at least
 * 30s; ordinary reviews keep the configured fast-fail budget.
 */
export function reviewTimeoutBudget(timeoutMs: number, reasoningEffort?: string): number {
  return reasoningEffort ? Math.max(timeoutMs, 30_000) : timeoutMs
}

/** Provider route description for diagnostics. */
interface Route {
  tag: string
  provider: string
  model: string
  reasoningEffort?: string
}

/**
 * Reviewer backed by `ctx.llm.stream`. Tries the primary provider/model and
 * falls back to the configured fallback route on any provider/stream error.
 * Timeout and parsing failures throw so the guard service can apply
 * fail-closed policy.
 */
export class DshLlmReviewer implements LlmReviewer {
  private readonly ctx: Context
  private readonly config: GuardConfig

  constructor(ctx: Context, config: GuardConfig) {
    this.ctx = ctx
    this.config = config
  }

  async review(request: LlmReviewRequest): Promise<LlmReviewResult> {
    const llm = this.ctx.get('llm') as LlmStream | undefined
    if (!llm) throw new Error('llm service unavailable (no route)')

    const scriptText = request.script ? `\n\nScript being executed (shell text):\n${request.script}` : ''
    const deletionReasonText = request.deletionReason ? `\n\nAgent-provided deletion reason:\n${request.deletionReason}` : ''
    const userMessage = createNoticeMessage(
      `Command: ${request.command}${scriptText}${deletionReasonText}`,
      'dsh-auto-guard LLM review request',
    ) as unknown as UserMessage

    const primary: Route = {
      tag: 'primary',
      provider: this.config.provider,
      model: this.config.model,
      reasoningEffort: request.reasoningEffort ?? this.config.reasoningEffort,
    }
    try {
      return await this.call(llm, primary, userMessage, request)
    } catch (primaryError) {
      // Fallback to the alternate official route when primary is unavailable.
      const fallback: Route = {
        tag: 'fallback',
        provider: this.config.fallbackProvider,
        model: this.config.fallbackModel,
        ...(request.reasoningEffort ? { reasoningEffort: request.reasoningEffort } : {}),
      }
      try {
        return await this.call(llm, fallback, userMessage, request)
      } catch (fallbackError) {
        throw new LlmUnavailableError(String(primaryError), String(fallbackError))
      }
    }
  }

  private async call(
    llm: LlmStream,
    route: Route,
    userMessage: UserMessage,
    request: LlmReviewRequest,
  ): Promise<LlmReviewResult> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), reviewTimeoutBudget(this.config.timeoutMs, route.reasoningEffort))

    const options: GenerateOptions = {
      provider: route.provider,
      model: route.model,
      messages: [userMessage],
      system: REVIEW_SYSTEM_PROMPT,
      ...(route.reasoningEffort !== undefined ? { reasoningEffort: route.reasoningEffort as GenerateOptions['reasoningEffort'] } : {}),
      signal: request.signal ? AbortSignal.any([request.signal, controller.signal]) : controller.signal,
    }

    try {
      let text = ''
      for await (const chunk of llm.stream(options)) {
        if (chunk.type === 'text-delta') text += chunk.text
        if (chunk.type === 'finish' && chunk.reason.kind === 'error') {
          throw new Error(`stream error (${route.tag}): ${chunk.reason.failure.message}`)
        }
        if (chunk.type === 'finish' && chunk.reason.kind === 'aborted') {
          throw new Error(`stream aborted (${route.tag}): ${chunk.reason.failure.message}`)
        }
      }
      const parsed = parseReviewJson(text)
      if (!parsed) throw new Error(`unparseable reviewer output (${route.tag})`)
      return parsed
    } finally {
      clearTimeout(timer)
    }
  }
}

export class LlmUnavailableError extends Error {
  constructor(primary: string, fallback: string) {
    super(`LLM unavailable (primary: ${primary}; fallback: ${fallback})`)
    this.name = 'LlmUnavailableError'
  }
}
