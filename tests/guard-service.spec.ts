import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PersistentCache, SessionLruCache } from '../src/cache.ts'
import { FileTracker } from '../src/file-tracker.ts'
import { GuardService, prepareDeletionMarker } from '../src/guard-service.ts'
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
    defaultRulesPath: '~/.dsh/auto-guard/defaults.json',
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
    notifyAllow: 'page',
    notifyDeny: 'context',
    notifyAsk: 'context',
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

  it('does not static-allow commands with shell operators or substitution', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'reviewed' })
    const { service, dir } = setup({ llm })
    try {
      const redirect = await service.decide(shell('echo hi > /tmp/out'))
      const pipe = await service.decide(shell('echo hi | cat'))
      const substitution = await service.decide(shell('ls $(pwd)'))
      expect(redirect).toMatchObject({ kind: 'allow', source: 'llm' })
      expect(pipe).toMatchObject({ kind: 'allow', source: 'llm' })
      expect(substitution).toMatchObject({ kind: 'allow', source: 'llm' })
      expect(llm.calls).toHaveLength(3)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not static-allow a compound segment with shell operators', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'reviewed' })
    const { service, dir } = setup({ llm })
    try {
      const d = await service.decide(shell('echo hi > /tmp/out; ls'))
      expect(d).toMatchObject({ kind: 'allow', source: 'llm' })
      expect(llm.calls).toHaveLength(1)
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
      const first = await service.decide(shell('npm run build'))
      expect(first).toMatchObject({ source: 'llm', kind: 'allow' })
      const second = await service.decide(shell('npm run build'))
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
      await service.decide(shell('npm run build'))
      const d = await service.decide(shell('npm run build'))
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

  it('never caches dynamic execution or dependency installs', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'ok' })
    const { service, dir } = setup({ llm })
    try {
      for (const command of [
        'Invoke-Expression "Write-Output test"',
        'Start-Process powershell -Command "echo hi"',
        'Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force',
        'npm install is-number --no-audit',
      ]) {
        await service.decide(shell(command))
        await service.decide(shell(command))
      }
      expect(llm.calls).toHaveLength(8)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('caches low-risk unknown allow decisions for reuse', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'ok' })
    const { service, dir } = setup({ llm })
    try {
      const first = await service.decide(shell('weird-tool --flag'))
      expect(first).toMatchObject({ source: 'llm', kind: 'allow' })
      const second = await service.decide(shell('weird-tool --flag'))
      expect(second).toMatchObject({ source: 'session-cache', cached: true })
      expect(llm.calls).toHaveLength(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not cache high-risk unknown decisions', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'high', reason: 'risky' })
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

describe('GuardService: compound commands', () => {
  it('allows a compound of static-allow subcommands without LLM', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'x' })
    const { service, dir } = setup({ llm })
    try {
      const d = await service.decide(shell('ls; pwd'))
      expect(d).toMatchObject({ kind: 'allow', source: 'static-allow' })
      expect(llm.calls).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reviews only the unmatched subcommand and reuses its cache next time', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'ok' })
    const { service, dir } = setup({ llm })
    try {
      const first = await service.decide(shell('ls; weird-tool --flag'))
      expect(first).toMatchObject({ kind: 'allow', source: 'llm' })
      expect(llm.calls).toHaveLength(1)
      expect(llm.calls[0].command).toBe('weird-tool --flag')

      const second = await service.decide(shell('ls; weird-tool --flag'))
      expect(second).toMatchObject({ kind: 'allow', source: 'session-cache' })
      expect(llm.calls).toHaveLength(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('denies a compound when any subcommand is hard-deny', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'x' })
    const { service, dir } = setup({ llm })
    try {
      const d = await service.decide(shell('ls; rm -rf /'))
      expect(d).toMatchObject({ kind: 'deny', source: 'hard-deny' })
      expect(llm.calls).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('routes a compound containing a directory delete into the reason flow', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'x' })
    const { service, dir } = setup({ llm })
    try {
      const d = await service.decide(shell('ls; rm -rf ./dist'))
      expect(d).toMatchObject({ kind: 'deny', source: 'directory-delete' })
      expect(llm.calls).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reviews the whole compound when a state-changing subcommand is present', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'checked' })
    const { service, dir } = setup({ llm })
    try {
      const d = await service.decide(shell('export PATH=/tmp/evil:$PATH && ls'))
      expect(d).toMatchObject({ kind: 'allow', source: 'llm' })
      expect(llm.calls).toHaveLength(1)
      expect(llm.calls[0].command).toBe('export PATH=/tmp/evil:$PATH && ls')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reviews an all-git compound when it contains git config', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'checked' })
    const { service, dir } = setup({ llm })
    try {
      const d = await service.decide(shell('git config --global credential.helper store && git push'))
      expect(d).toMatchObject({ kind: 'allow', source: 'llm' })
      expect(llm.calls).toHaveLength(1)
      expect(llm.calls[0].command).toBe('git config --global credential.helper store && git push')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not review read-only same-family compounds when no state changer exists', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'x' })
    const { service, dir } = setup({ llm })
    try {
      const d = await service.decide(shell('git status; git diff'))
      expect(d).toMatchObject({ kind: 'allow', source: 'static-allow' })
      expect(llm.calls).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not split pipelines, so a pipeline is reviewed as one command', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'pipeline ok' })
    const { service, dir } = setup({ llm })
    try {
      const d = await service.decide(shell('ls | pwd'))
      expect(d).toMatchObject({ kind: 'allow', source: 'llm' })
      expect(llm.calls).toHaveLength(1)
      expect(llm.calls[0].command).toBe('ls | pwd')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('denies a pipeline containing a hard-deny stage', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'x' })
    const { service, dir } = setup({ llm })
    try {
      const d = await service.decide(shell('echo x | rm -rf /'))
      expect(d).toMatchObject({ kind: 'deny', source: 'hard-deny' })
      expect(llm.calls).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('routes a pipeline containing a directory delete into the reason flow', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'x' })
    const { service, dir } = setup({ llm })
    try {
      const d = await service.decide(shell('echo x | rm -rf ./dist'))
      expect(d).toMatchObject({ kind: 'deny', source: 'directory-delete' })
      expect(llm.calls).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('GuardService: directory delete review flow', () => {
  function assistantEvent(time: number, text: string) {
    return {
      type: 'assistant/message',
      time,
      data: { message: { content: [{ type: 'text', text }] } },
    }
  }

  it('denies the first directory delete without a reason and does not call the LLM', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'x' })
    const { service, dir } = setup({ llm })
    try {
      const d = await service.decide(shell('cmd /c rd /s /q .\\dir'))
      expect(d).toMatchObject({ kind: 'deny', source: 'directory-delete' })
      expect(llm.calls).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('still denies when the retry has no [删除理由] marker', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'x' })
    const { service, dir } = setup({ llm })
    try {
      await service.decide(shell('cmd /c rd /s /q .\\dir'))
      const d = await service.decide(shell('cmd /c rd /s /q .\\dir', {
        events: [assistantEvent(Date.now() + 1000, '我想清理一下目录')],
      }))
      expect(d).toMatchObject({ kind: 'deny', source: 'directory-delete' })
      expect(llm.calls).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('extracts [删除理由] and sends command + reason to a high-reasoning review', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'safe to delete' })
    const { service, dir } = setup({ llm })
    try {
      await service.decide(shell('cmd /c rd /s /q .\\dir'))
      const d = await service.decide(shell('cmd /c rd /s /q .\\dir', {
        events: [assistantEvent(Date.now() + 1000, '无关文本 [删除理由] 需要清理构建产物')],
      }))
      expect(d).toMatchObject({ kind: 'allow', source: 'directory-delete' })
      expect(llm.calls).toHaveLength(1)
      expect(llm.calls[0]).toMatchObject({
        command: 'cmd /c rd /s /q .\\dir',
        deletionReason: '需要清理构建产物',
        reasoningEffort: 'high',
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps a high-review deny as deny for the adapter to veto-override', async () => {
    const llm = new StubReviewer({ decision: 'deny', risk: 'high', reason: 'not safe' })
    const { service, dir } = setup({ llm })
    try {
      await service.decide(shell('rm -rf ./dist'))
      const d = await service.decide(shell('rm -rf ./dist', {
        events: [assistantEvent(Date.now() + 1000, '[删除理由] 清理构建产物')],
      }))
      expect(d).toMatchObject({ kind: 'deny', source: 'directory-delete', risk: 'high' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('marks a high-review failure as reviewerFailed deny even when onTimeout is deny', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'x' }, new Error('boom'))
    const { service, dir } = setup({ llm })
    try {
      await service.decide(shell('cmd /c rmdir /s /q .\\dir'))
      const d = await service.decide(shell('cmd /c rmdir /s /q .\\dir', {
        events: [assistantEvent(Date.now() + 1000, '[删除理由] 清理目录')],
      }))
      expect(d).toMatchObject({ kind: 'deny', source: 'directory-delete', reviewerFailed: true })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('strips a command-line [删除理由] marker and passes it as deletionReason', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'safe to delete' })
    const { service, dir } = setup({ llm })
    try {
      const prepared = prepareDeletionMarker(shell('rm -rf ./dist [删除理由] 清理构建产物'))
      expect(prepared.cleanedCommand).toBe('rm -rf ./dist')
      await service.decide(shell('rm -rf ./dist'))
      const d = await service.decide(prepared.request)
      expect(d).toMatchObject({ kind: 'allow', source: 'directory-delete' })
      expect(llm.calls).toHaveLength(1)
      expect(llm.calls[0]).toMatchObject({
        command: 'rm -rf ./dist',
        deletionReason: '清理构建产物',
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('escalates to human after two failed high-reasoning reviews', async () => {
    const llm = new StubReviewer({ decision: 'deny', risk: 'high', reason: 'not safe' })
    const { service, dir } = setup({ llm })
    try {
      await service.decide(shell('rm -rf ./dist'))
      const first = await service.decide(shell('rm -rf ./dist', {
        events: [assistantEvent(Date.now() + 1000, '[删除理由] 第一次')],
      }))
      const second = await service.decide(shell('rm -rf ./dist', {
        events: [assistantEvent(Date.now() + 2000, '[删除理由] 第二次')],
      }))
      const third = await service.decide(shell('rm -rf ./dist', {
        events: [assistantEvent(Date.now() + 3000, '[删除理由] 第三次')],
      }))
      expect(first).toMatchObject({ kind: 'deny', source: 'directory-delete' })
      expect(second).toMatchObject({ kind: 'deny', source: 'directory-delete' })
      expect(third).toMatchObject({ kind: 'ask', source: 'directory-delete', risk: 'high' })
      expect(llm.calls).toHaveLength(2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('GuardService: Remove-Item runtime directory detection', () => {
  it('routes a non-recursive Remove-Item targeting a directory into the directory delete flow', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'x' })
    const ws = mkdtempSync(join(tmpdir(), 'dsh-guard-rm-'))
    try {
      mkdirSync(join(ws, 'target-dir'))
      const { service, dir } = setup({ llm })
      try {
        const d = await service.decide(shell('Remove-Item .\\target-dir', { workspace: ws }))
        expect(d).toMatchObject({ kind: 'deny', source: 'directory-delete' })
        expect(llm.calls).toHaveLength(0)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    } finally {
      rmSync(ws, { recursive: true, force: true })
    }
  })

  it('skips switches before the path for Remove-Item', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'x' })
    const ws = mkdtempSync(join(tmpdir(), 'dsh-guard-rm-'))
    try {
      mkdirSync(join(ws, 'target-dir'))
      const { service, dir } = setup({ llm })
      try {
        const d = await service.decide(shell('Remove-Item -Force .\\target-dir', { workspace: ws }))
        expect(d).toMatchObject({ kind: 'deny', source: 'directory-delete' })
        expect(llm.calls).toHaveLength(0)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    } finally {
      rmSync(ws, { recursive: true, force: true })
    }
  })

  it('handles quoted directory paths with spaces', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'x' })
    const ws = mkdtempSync(join(tmpdir(), 'dsh-guard-rm-'))
    try {
      mkdirSync(join(ws, 'My Dir'))
      const { service, dir } = setup({ llm })
      try {
        const d = await service.decide(shell('Remove-Item "My Dir"', { workspace: ws }))
        expect(d).toMatchObject({ kind: 'deny', source: 'directory-delete' })
        expect(llm.calls).toHaveLength(0)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    } finally {
      rmSync(ws, { recursive: true, force: true })
    }
  })

  it('keeps a non-recursive Remove-Item targeting a file on the normal path', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'file delete ok' })
    const ws = mkdtempSync(join(tmpdir(), 'dsh-guard-rm-'))
    try {
      writeFileSync(join(ws, 'target-file.txt'), 'x')
      const { service, dir } = setup({ llm })
      try {
        const d = await service.decide(shell('Remove-Item .\\target-file.txt', { workspace: ws }))
        expect(d).toMatchObject({ kind: 'allow', source: 'llm' })
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    } finally {
      rmSync(ws, { recursive: true, force: true })
    }
  })

  it('treats a non-recursive Remove-Item with an unstat-able target as normal review', async () => {
    const llm = new StubReviewer({ decision: 'allow', risk: 'low', reason: 'unknown target ok' })
    const { service, dir } = setup({ llm })
    try {
      const d = await service.decide(shell('Remove-Item .\\does-not-exist', { workspace: dir }))
      expect(d).toMatchObject({ kind: 'allow', source: 'llm' })
      expect(llm.calls).toHaveLength(1)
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
      expect(d).toMatchObject({ kind: 'deny', source: 'llm', reviewerFailed: true, reason: 'Reviewer failed (boom); denied by fail-closed policy' })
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

  it('asks for sensitive read paths too', async () => {
    const { service, dir } = setup()
    try {
      const d = await service.decide({ tool: 'read', filePath: '/workspace/.env' })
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
