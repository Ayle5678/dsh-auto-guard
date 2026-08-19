import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PersistentCache, SessionLruCache } from '../src/cache.ts'
import { FileTracker } from '../src/file-tracker.ts'
import { GuardService } from '../src/guard-service.ts'
import { readDefaults } from '../src/rules.ts'
import type { LlmReviewer, LlmReviewRequest } from '../src/llm.ts'
import type { GuardConfig, GuardRequest, LlmReviewResult } from '../src/types.ts'

class StubReviewer implements LlmReviewer {
  calls: LlmReviewRequest[] = []
  constructor(
    private readonly result: LlmReviewResult,
    private readonly throwError: Error | undefined = undefined,
  ) {}

  async review(request: LlmReviewRequest): Promise<LlmReviewResult> {
    this.calls.push(request)
    if (this.throwError) throw this.throwError
    return this.result
  }
}

function makeConfig(overrides: Partial<GuardConfig> = {}): GuardConfig {
  return {
    rulesPath: '~/.dsh/auto-guard/rules.json',
    cachePath: '~/.dsh/auto-guard/cache.json',
    provider: 'deepseek',
    model: 'deepseek-v4-flash',
    reasoningEffort: 'off',
    fallbackProvider: 'deepseek-official',
    fallbackModel: 'deepseek-v4-flash',
    timeoutMs: 100,
    lowRiskTtlDays: 30,
    mediumRiskTtlDays: 7,
    onTimeout: 'deny',
    notifyCacheHit: true,
    notifyLlmDecision: true,
    fileTrackerDefault: 'ask',
    fileTrackerWindowSec: 5,
    sessionCacheSize: 16,
    ...overrides,
  }
}

function setup(overrides: { config?: Partial<GuardConfig>; llm?: LlmReviewer } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-guard-svc-'))
  const config = makeConfig(overrides.config)
  const sessionCache = new SessionLruCache(config.sessionCacheSize)
  const persistentCache = new PersistentCache(join(dir, 'cache.json'))
  const llm = overrides.llm ?? new StubReviewer({ decision: 'allow', risk: 'low', reason: 'seems fine' })
  const fileTracker = new FileTracker(config.fileTrackerWindowSec * 1000)
  const service = new GuardService({ config, rules: readDefaults(), sessionCache, persistentCache, llmReviewer: llm, fileTracker })
  return { service, sessionCache, persistentCache, fileTracker, dir }
}

function shell(command: string, overrides: Partial<GuardRequest> = {}): GuardRequest {
  return { tool: 'bash', command, session: 's1', workspace: '/workspace/a', ...overrides }
}

describe('GuardService: rules layer', () => {
  it('allows static whitelist commands without LLM', async () => {
    const { service, dir } = setup()
    try {
      const llm = (service as unknown as { llmReviewer: StubReviewer }).llmReviewer
      const d = await service.decide(shell('ls'))
      expect(d).toMatchObject({ kind: 'allow', source: 'static-allow' })
      expect(llm.calls).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('denies absolute blacklist commands and guardReason mirrors it', async () => {
    const { service, dir } = setup()
    try {
      const d = await service.decide(shell('rm -rf /'))
      expect(d).toMatchObject({ kind: 'deny', source: 'hard-deny' })
      expect(service.guardReason(shell('rm -rf /'))).toBeDefined()
      expect(service.guardReason(shell('ls'))).toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('allows user-confirmed rules without LLM', async () => {
    const { service, dir } = setup()
    try {
      const d = await service.decide(shell('git push'))
      expect(d).toMatchObject({ kind: 'allow', source: 'user-confirmed' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('passes through tool types outside the guard scope', async () => {
    const { service, dir } = setup()
    try {
      const d = await service.decide({ tool: 'read', filePath: '/tmp/x' })
      expect(d).toEqual({ kind: 'allow', source: 'passthrough' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('GuardService: caches', () => {
  it('caches cacheable allow decisions in session cache and reuses them', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'approved' })
    const { service, dir } = setup({ llm })
    try {
      const first = await service.decide(shell('npm install'))
      expect(first).toMatchObject({ source: 'llm', kind: 'allow' })
      const second = await service.decide(shell('npm install'))
      expect(second).toMatchObject({ source: 'session-cache', cached: true, reason: 'approved' })
      expect(llm.calls).toHaveLength(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reuses persistent cache across sessions within the same workspace', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'approved once' })
    const { service, dir } = setup({ llm })
    try {
      await service.decide(shell('npm test'))
      // New session, same workspace → persistent cache hit (no LLM call).
      const d = await service.decide(shell('npm test', { session: 's2' }))
      expect(d).toMatchObject({ source: 'persistent-cache', cached: true })
      expect(llm.calls).toHaveLength(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not cache high-risk decisions', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'high', reason: 'risky' })
    const { service, dir } = setup({ llm })
    try {
      await service.decide(shell('npm install'))
      const d = await service.decide(shell('npm install'))
      expect(d.source).toBe('llm')
      expect(llm.calls).toHaveLength(2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('never caches always-review commands', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'ok' })
    const { service, dir } = setup({ llm })
    try {
      await service.decide(shell('bash setup.sh'))
      await service.decide(shell('bash setup.sh'))
      expect(llm.calls).toHaveLength(2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('never caches unknown commands', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'ok' })
    const { service, dir } = setup({ llm })
    try {
      await service.decide(shell('weird-tool --flag'))
      await service.decide(shell('weird-tool --flag'))
      expect(llm.calls).toHaveLength(2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('GuardService: LLM failure', () => {
  it('fails closed to deny by default', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'x' }, new Error('boom'))
    const { service, dir } = setup({ llm })
    try {
      const d = await service.decide(shell('weird-tool'))
      expect(d).toMatchObject({ kind: 'deny', source: 'llm', reason: 'Reviewer failed; denied by fail-closed policy' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('can fail open to ask when configured', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'x' }, new Error('boom'))
    const { service, dir } = setup({ config: { onTimeout: 'ask' }, llm })
    try {
      const d = await service.decide(shell('weird-tool'))
      expect(d).toMatchObject({ kind: 'ask', source: 'llm' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('GuardService: sensitive path gate', () => {
  it('asks for sensitive write/edit paths without reviewing content', async () => {
    const { service, dir } = setup()
    try {
      const d = await service.decide({ tool: 'write', filePath: '/workspace/.env', content: 'SECRET=1' })
      expect(d).toMatchObject({ kind: 'ask', source: 'sensitive-path' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('allows non-sensitive write paths without LLM', async () => {
    const { service, dir } = setup()
    try {
      const d = await service.decide({ tool: 'write', filePath: '/workspace/src/app.ts', content: 'export {}' })
      expect(d).toMatchObject({ kind: 'allow', source: 'passthrough' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('GuardService: file tracker', () => {
  it('asks for a same-command write-and-execute sequence before LLM', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'x' })
    const { service, dir } = setup({ llm, config: { fileTrackerDefault: 'ask' } })
    try {
      const d = await service.decide(shell('echo hi > /tmp/same-cmd.sh && bash /tmp/same-cmd.sh'))
      expect(d).toMatchObject({ kind: 'ask', source: 'file-tracker' })
      expect(llm.calls).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('detects cross-command write-then-execute and honors deny default', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'x' })
    const { service, dir } = setup({ llm, config: { fileTrackerDefault: 'deny' } })
    try {
      await service.decide(shell('echo hi > /tmp/cross-cmd.sh'))
      const d = await service.decide(shell('bash /tmp/cross-cmd.sh'))
      expect(d).toMatchObject({ kind: 'deny', source: 'file-tracker' })
      // First command was unknown → one LLM call; the execute step was caught by the tracker.
      expect(llm.calls).toHaveLength(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('GuardService: LLM JSON parsing', () => {
  it('parses strict JSON responses', async () => {
    const { parseReviewJson } = await import('../src/review-parse.ts')
    expect(parseReviewJson('{"decision":"allow","risk":"low","reason":"hello"}')).toEqual({ decision: 'allow', risk: 'low', reason: 'hello' })
    expect(parseReviewJson('```json\n{"decision":"deny","risk":"high","reason":"x"}\n```')).toMatchObject({ decision: 'deny', risk: 'high' })
    expect(parseReviewJson('prefix {"decision":"ask","risk":"medium","reason":"y"} suffix')).toMatchObject({ decision: 'ask', risk: 'medium' })
  })

  it('rejects invalid JSON', async () => {
    const { parseReviewJson } = await import('../src/review-parse.ts')
    expect(parseReviewJson('not json')).toBeUndefined()
    expect(parseReviewJson('{"decision":"lol","risk":"low","reason":""}')).toBeUndefined()
  })
})
