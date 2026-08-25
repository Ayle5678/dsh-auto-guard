import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { entryForDecision, PersistentCache, SessionLruCache } from '../src/cache.ts'
import { FileTracker } from '../src/file-tracker.ts'
import { GuardService } from '../src/guard-service.ts'
import { loadRules } from '../src/rules.ts'
import { TemplateCache } from '../src/template-cache.ts'
import type { LlmReviewer, LlmReviewRequest } from '../src/llm.ts'
import type { GuardConfig, GuardRequest, LlmReviewResult } from '../src/types.ts'

class StubReviewer implements LlmReviewer {
  calls: LlmReviewRequest[] = []
  async review(request: LlmReviewRequest): Promise<LlmReviewResult> {
    this.calls.push(request)
    return { decision: 'allow', risk: 'low', reason: 'ok' }
  }
}

function makeConfig(): GuardConfig {
  return {
    rulesPath: '~/.dsh/auto-guard/rules.json',
    defaultRulesPath: '~/.dsh/auto-guard/defaults.json',
    cachePath: '~/.dsh/auto-guard/cache.json',
    apiBase: '',
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    apiKey: '',
    apiKeyMasked: '',
    provider: 'deepseek-official',
    model: 'deepseek-v4-flash',
    reasoningEffort: 'off',
    fallbackProvider: 'deepseek-official',
    fallbackModel: 'deepseek-v4-flash',
    timeoutMs: 100,
    lowRiskTtlDays: 30,
    mediumRiskTtlDays: 7,
    onTimeout: 'deny',
    headlessMode: 'deny',
    notifyCacheHit: true,
    notifyLlmDecision: true,
    notifyAllow: 'page',
    notifyDeny: 'context',
    notifyAsk: 'context',
    fileTrackerDefault: 'ask',
    fileTrackerWindowSec: 5,
    sessionCacheSize: 16,
    alwaysReviewCacheTtlMinutes: 30,
    examineEnabled: false,
    auditDbPath: '~/.dsh/auto-guard/audit.db',
    auditPassword: '',
    auditPasswordMasked: '',
    historyEnabled: false,
    autoAnalyzeEnabled: false,
    historyDays: 60,
    historyMinTotal: 4,
    historyMinLlm: 1,
    learnedCacheableMinTotal: 8,
    analyzeIntervalDays: 15,
    learnedRulesPath: '~/.dsh/auto-guard/learned-rules.json',
    learnedBackupPath: '~/.dsh/auto-guard/learned-rules.backup.json',
    analyzeStatePath: '~/.dsh/auto-guard/analyze-state.json',
  }
}

function shell(command: string): GuardRequest {
  return { tool: 'bash', command, session: 's1', workspace: '/workspace/a' }
}

describe('TemplateCache', () => {
  it('returns an allow for a variant with the same skeleton', () => {
    const cache = new TemplateCache()
    cache.setCacheablePatterns([{ pattern: 'python -m pytest * -q', reason: 'learned' }])
    cache.set('python -m pytest a.py -q', entryForDecision({ kind: 'allow', risk: 'low', reason: 'ok' }, 60_000))
    const hit = cache.get('python -m pytest b.py -q')
    expect(hit).toMatchObject({ decision: 'allow', risk: 'low' })
  })

  it('does not return entries for non-matching commands', () => {
    const cache = new TemplateCache()
    cache.setCacheablePatterns([{ pattern: 'python -m pytest * -q', reason: 'learned' }])
    cache.set('python -m pytest a.py -q', entryForDecision({ kind: 'allow', risk: 'low' }, 60_000))
    expect(cache.get('python other.py')).toBeUndefined()
  })

  it('serves a hit for --flag=value parameter variants', () => {
    const cache = new TemplateCache()
    cache.setCacheablePatterns([{ pattern: 'python run_pipeline --days=*', reason: 'learned' }])
    cache.set('python run_pipeline --days=1', entryForDecision({ kind: 'allow', risk: 'low', reason: 'ok' }, 60_000))
    const hit = cache.get('python run_pipeline --days=2')
    expect(hit).toMatchObject({ decision: 'allow', risk: 'low' })
  })
})

describe('GuardService: template cache', () => {
  it('serves a learned template hit for a parameter variant without LLM', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-guard-tmpl-svc-'))
    try {
      const config = makeConfig()
      config.rulesPath = join(dir, 'rules.json')
      config.defaultRulesPath = join(dir, 'defaults.json')
      config.cachePath = join(dir, 'cache.json')
      const sessionCache = new SessionLruCache(config.sessionCacheSize)
      const persistentCache = new PersistentCache(config.cachePath)
      const llm = new StubReviewer()
      const fileTracker = new FileTracker(config.fileTrackerWindowSec * 1000)
      const templateCache = new TemplateCache()
      templateCache.setCacheablePatterns([{ pattern: 'python -m pytest * -q', reason: 'learned template' }])
      const service = new GuardService({
        config,
        rules: loadRules(config.rulesPath, config.defaultRulesPath),
        sessionCache,
        persistentCache,
        llmReviewer: llm,
        fileTracker,
        templateCache,
      })

      const first = await service.decide(shell('python -m pytest a.py -q'))
      expect(first).toMatchObject({ kind: 'allow', source: 'llm' })
      expect(llm.calls).toHaveLength(1)

      const second = await service.decide(shell('python -m pytest b.py -q'))
      expect(second).toMatchObject({ kind: 'allow', source: 'learned', cached: true })
      expect(service.stats.learnedHits).toBe(1)
      expect(llm.calls).toHaveLength(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not let template cache bypass always-review commands', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-guard-tmpl-svc-'))
    try {
      const config = makeConfig()
      config.rulesPath = join(dir, 'rules.json')
      config.defaultRulesPath = join(dir, 'defaults.json')
      config.cachePath = join(dir, 'cache.json')
      const sessionCache = new SessionLruCache(config.sessionCacheSize)
      const persistentCache = new PersistentCache(config.cachePath)
      const llm = new StubReviewer()
      const fileTracker = new FileTracker(config.fileTrackerWindowSec * 1000)
      const templateCache = new TemplateCache()
      templateCache.setCacheablePatterns([{ pattern: 'bash *', reason: 'learned template' }])
      const service = new GuardService({
        config,
        rules: loadRules(config.rulesPath, config.defaultRulesPath),
        sessionCache,
        persistentCache,
        llmReviewer: llm,
        fileTracker,
        templateCache,
      })

      await service.decide(shell('bash setup.sh'))
      const second = await service.decide(shell('bash other.sh'))
      expect(second.source).toBe('llm')
      expect(llm.calls).toHaveLength(2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
