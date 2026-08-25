import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadAnalyzeState, saveAnalyzeState, shouldRunAutoAnalysis, updateLastAnalysis } from '../src/analyze-state.ts'

const dirs: string[] = []
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'dsh-guard-analyze-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('analyze-state', () => {
  it('returns empty state when the file is missing', () => {
    expect(loadAnalyzeState(join(tmp(), 'missing.json'))).toEqual({})
  })

  it('round-trips lastAnalysisAt', () => {
    const path = join(tmp(), 'state.json')
    const at = new Date('2026-01-01T00:00:00.000Z')
    updateLastAnalysis(path, at)
    expect(loadAnalyzeState(path).lastAnalysisAt).toBe(at.toISOString())
  })

  it('should run when no analysis has happened', () => {
    expect(shouldRunAutoAnalysis({}, 15)).toBe(true)
  })

  it('should not run before the interval elapses', () => {
    const now = new Date('2026-08-24T00:00:00.000Z')
    const last = new Date('2026-08-20T00:00:00.000Z')
    expect(shouldRunAutoAnalysis({ lastAnalysisAt: last.toISOString() }, 15, now)).toBe(false)
  })

  it('should run after the interval elapses', () => {
    const now = new Date('2026-08-24T00:00:00.000Z')
    const last = new Date('2026-08-01T00:00:00.000Z')
    expect(shouldRunAutoAnalysis({ lastAnalysisAt: last.toISOString() }, 15, now)).toBe(true)
  })
})
