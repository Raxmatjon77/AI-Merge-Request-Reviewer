import type { ChangedFile, ProcessedDiff } from '../types/index.js'
import { config } from '../config/index.js'

const SKIP_PATTERNS: Array<RegExp> = [
  /^package-lock\.json$/,
  /^yarn\.lock$/,
  /^pnpm-lock\.yaml$/,
  /\.min\.js$/,
  /\.min\.css$/,
  /\.map$/,
  /^dist\//,
  /^build\//,
  /^\.next\//,
  /^__pycache__\//,
  /\.generated\.ts$/,
  /\.pb\.go$/,
  /\.pb\.ts$/,
]

function shouldSkip(filename: string): boolean {
  return SKIP_PATTERNS.some((p) => p.test(filename))
}

function estimateTokens(content: string): number {
  return Math.ceil(content.length / 4)
}

function isTestFile(filename: string): boolean {
  return (
    filename.includes('.test.') ||
    filename.includes('.spec.') ||
    filename.includes('__tests__') ||
    filename.includes('/test/') ||
    filename.includes('/tests/')
  )
}

export async function processDiff(
  rawDiff: string,
  changedFiles: ChangedFile[],
): Promise<ProcessedDiff> {
  const maxTokens = config.claude.maxDiffTokens

  // Split raw diff into per-file sections
  const fileSections = splitDiffByFile(rawDiff)

  // Filter out skipped files
  const eligible = changedFiles.filter((f) => !shouldSkip(f.filename))
  const skippedByPattern = changedFiles
    .filter((f) => shouldSkip(f.filename))
    .map((f) => f.filename)

  // Sort: non-test files first, then by most changed lines
  const sorted = [...eligible].sort((a, b) => {
    const aIsTest = isTestFile(a.filename) ? 1 : 0
    const bIsTest = isTestFile(b.filename) ? 1 : 0
    if (aIsTest !== bIsTest) return aIsTest - bIsTest
    return b.additions + b.deletions - (a.additions + a.deletions)
  })

  const includedSections: string[] = []
  const includedFilenames = new Set<string>()
  let tokenBudget = maxTokens

  for (const file of sorted) {
    const section = fileSections.get(file.filename)
    if (!section) continue

    const tokens = estimateTokens(section)
    if (tokens <= tokenBudget) {
      includedSections.push(section)
      includedFilenames.add(file.filename)
      tokenBudget -= tokens
    }
  }

  const omittedFiles = [
    ...skippedByPattern,
    ...sorted.filter((f) => !includedFilenames.has(f.filename)).map((f) => f.filename),
  ]

  const isTruncated = omittedFiles.length > 0

  let content = includedSections.join('\n')
  if (isTruncated) {
    content += `\n\n[TRUNCATED: ${omittedFiles.length} files omitted due to size limit: ${omittedFiles.join(', ')}]`
  }

  const totalAdditions = changedFiles.reduce((s, f) => s + f.additions, 0)
  const totalDeletions = changedFiles.reduce((s, f) => s + f.deletions, 0)

  return {
    content,
    totalFiles: changedFiles.length,
    includedFiles: includedFilenames.size,
    totalAdditions,
    totalDeletions,
    isTruncated,
    omittedFiles,
    estimatedTokens: estimateTokens(content),
  }
}

function splitDiffByFile(rawDiff: string): Map<string, string> {
  const map = new Map<string, string>()
  // Split on "diff --git" boundaries
  const parts = rawDiff.split(/(?=^diff --git )/m)

  for (const part of parts) {
    if (!part.trim()) continue

    // Try to extract filename from diff header
    const match = part.match(/^diff --git a\/.+ b\/(.+)$/m)
    if (match) {
      const filename = match[1]!.trim()
      map.set(filename, part.trim())
      continue
    }

    // Fallback: try +++ b/filename
    const plusMatch = part.match(/^\+\+\+ b\/(.+)$/m)
    if (plusMatch) {
      const filename = plusMatch[1]!.trim()
      map.set(filename, part.trim())
    }
  }

  return map
}
