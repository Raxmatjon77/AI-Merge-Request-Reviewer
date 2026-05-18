import { createHash } from 'crypto'
import type { ReviewResult, ProcessedDiff, ProjectContext } from '../types/index.js'
import { logger } from './logger.js'

interface CacheEntry {
  result: ReviewResult
  cachedAt: Date
}

const store = new Map<string, CacheEntry>()
const TTL_MS = 24 * 60 * 60 * 1000

export function buildCacheKey(
  prUrl: string,
  diff: ProcessedDiff,
  context: ProjectContext,
): string {
  const diffHash    = createHash('sha256').update(diff.content).digest('hex').slice(0, 12)
  const contextHash = createHash('sha256').update(context.compiled).digest('hex').slice(0, 8)
  return `${prUrl}::${diffHash}::${contextHash}`
}

export function getCached(key: string): ReviewResult | null {
  const entry = store.get(key)
  if (!entry) return null

  const age = Date.now() - entry.cachedAt.getTime()
  if (age > TTL_MS) {
    store.delete(key)
    logger.debug('Cache expired', { key })
    return null
  }

  logger.info('Cache hit — skipping Claude subprocess', { key })
  return entry.result
}

export function setCached(key: string, result: ReviewResult): void {
  store.set(key, { result, cachedAt: new Date() })
  logger.debug('Cache set', { key, size: store.size })
}

export function getCacheSize(): number {
  return store.size
}

export function pruneCache(): void {
  const now = Date.now()
  for (const [key, entry] of store.entries()) {
    if (now - entry.cachedAt.getTime() > TTL_MS) {
      store.delete(key)
    }
  }
}
