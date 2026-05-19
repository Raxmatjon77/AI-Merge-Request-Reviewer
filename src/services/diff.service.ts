import type { ChangedFile, ProcessedDiff } from '../types/index.js'
import { config } from '../config/index.js'
import { logger } from '../utils/logger.js'

const SKIP_PATTERNS: Array<RegExp> = [
  /^package-lock\.json$/,
  /^yarn\.lock$/,
  /^pnpm-lock\.yaml$/,
  /^bun\.lockb$/,
  /\.min\.js$/,
  /\.min\.css$/,
  /\.map$/,
  /\.snap$/,
  /\.fixture\./,
  /(^|\/)fixtures?\//,
  /^dist\//,
  /^build\//,
  /^\.next\//,
  /^coverage\//,
  /^__pycache__\//,
  /(^|\/)__snapshots__\//,
  /\.generated\.ts$/,
  /\.generated\.js$/,
  /\.pb\.go$/,
  /\.pb\.ts$/,
]

const SOURCE_EXTENSIONS = [
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.vue',
  '.svelte',
  '.go',
  '.rs',
  '.py',
  '.java',
  '.kt',
  '.cs',
  '.php',
  '.rb',
]

const CONFIG_FILENAMES = new Set([
  'package.json',
  'tsconfig.json',
  'vite.config.ts',
  'vite.config.js',
  'webpack.config.js',
  'next.config.js',
  'eslint.config.js',
  'Dockerfile',
  'docker-compose.yml',
])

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

function isDocFile(filename: string): boolean {
  return (
    filename.endsWith('.md') ||
    filename.endsWith('.mdx') ||
    filename.startsWith('docs/') ||
    filename.includes('/docs/')
  )
}

function isMigrationFile(filename: string): boolean {
  return filename.includes('migration') || filename.includes('/migrations/')
}

function isConfigFile(filename: string): boolean {
  const basename = filename.split('/').at(-1) ?? filename
  return CONFIG_FILENAMES.has(basename) || filename.startsWith('.github/workflows/')
}

function isSourceFile(filename: string): boolean {
  return SOURCE_EXTENSIONS.some((ext) => filename.endsWith(ext))
}

function getPriorityBucket(filename: string): number {
  if (isMigrationFile(filename)) return 0
  if (isConfigFile(filename)) return 1
  if (isSourceFile(filename) && !isTestFile(filename)) return 2
  if (isTestFile(filename)) return 3
  if (isDocFile(filename)) return 4
  return 5
}

function formatOmittedSummary(omittedFiles: string[]): string {
  const shown = omittedFiles.slice(0, 8)
  const suffix = omittedFiles.length > shown.length ? `, +${omittedFiles.length - shown.length} more` : ''
  return `${omittedFiles.length} files omitted: ${shown.join(', ')}${suffix}`
}

export async function processDiff(
  rawDiff: string,
  changedFiles: ChangedFile[],
): Promise<ProcessedDiff> {
  const maxTokens = config.claude.maxDiffTokens
  const reviewMode = config.claude.reviewMode

  // Split raw diff into per-file sections
  const fileSections = splitDiffByFile(rawDiff)

  // Filter out skipped files
  const eligible = changedFiles.filter((f) => !shouldSkip(f.filename))
  const skippedByPattern = changedFiles
    .filter((f) => shouldSkip(f.filename))
    .map((f) => f.filename)

  const sorted = [...eligible].sort((a, b) => {
    if (reviewMode === 'balanced') {
      const priorityDiff = getPriorityBucket(a.filename) - getPriorityBucket(b.filename)
      if (priorityDiff !== 0) return priorityDiff
    } else {
      const aIsTest = isTestFile(a.filename) ? 1 : 0
      const bIsTest = isTestFile(b.filename) ? 1 : 0
      if (aIsTest !== bIsTest) return aIsTest - bIsTest
    }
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
    content += `\n\n[TRUNCATED: ${formatOmittedSummary(omittedFiles)}]`
  }

  const totalAdditions = changedFiles.reduce((s, f) => s + f.additions, 0)
  const totalDeletions = changedFiles.reduce((s, f) => s + f.deletions, 0)

  const processed = {
    content,
    totalFiles: changedFiles.length,
    includedFiles: includedFilenames.size,
    totalAdditions,
    totalDeletions,
    isTruncated,
    omittedFiles,
    estimatedTokens: estimateTokens(content),
  }

  logger.info('Processed diff token budget', {
    reviewMode,
    maxTokens,
    estimatedTokens: processed.estimatedTokens,
    totalFiles: processed.totalFiles,
    includedFiles: processed.includedFiles,
    omittedFiles: processed.omittedFiles.length,
  })

  return processed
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
