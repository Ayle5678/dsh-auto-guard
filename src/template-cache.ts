/**
 * In-memory template cache for learned `cacheable` rules.
 *
 * When an LLM allows a command matching a learned cacheable pattern, the allow
 * decision is stored under that command's skeleton. Later variants with the
 * same structure (e.g. `--days 7` vs `--days 8`) can hit the template without
 * another LLM call.
 */
import { matchRule } from './rules.ts'
import { skeletonOf } from './skeleton.ts'
import type { CacheEntry } from './cache.ts'
import type { PatternRule } from './types.ts'

export class TemplateCache {
  private readonly entries = new Map<string, CacheEntry>()
  private patterns: PatternRule[] = []

  setCacheablePatterns(patterns: PatternRule[]): void {
    this.patterns = patterns
  }

  private matchingPattern(command: string): PatternRule | undefined {
    if (this.patterns.length === 0) return undefined
    return matchRule(command, this.patterns)
  }

  get(command: string): CacheEntry | undefined {
    const pattern = this.matchingPattern(command)
    if (!pattern) return undefined
    const key = skeletonOf(command)
    const entry = this.entries.get(key)
    if (!entry) return undefined
    if (entry.expiresAt <= Date.now()) {
      this.entries.delete(key)
      return undefined
    }
    return entry
  }

  set(command: string, entry: CacheEntry): void {
    const pattern = this.matchingPattern(command)
    if (!pattern) return
    this.entries.set(skeletonOf(command), entry)
  }

  clear(): void {
    this.entries.clear()
  }

  get size(): number {
    return this.entries.size
  }
}
