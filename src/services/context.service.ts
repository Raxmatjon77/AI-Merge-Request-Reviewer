import type { BaseGitProvider } from '../providers/base.provider.js'
import type { DetectedProvider, ContextFile, ProjectContext } from '../types/index.js'
import { logger } from '../utils/logger.js'
import { config } from '../config/index.js'

const CONTEXT_FILE_CANDIDATES: string[] = [
  'CLAUDE.md',
  '.claude/CLAUDE.md',
  'CONTRIBUTING.md',
  '.github/CONTRIBUTING.md',
  'docs/architecture.md',
  'docs/ARCHITECTURE.md',
  'docs/conventions.md',
  'docs/coding-standards.md',
  '.cursorrules',
]

export async function fetchProjectContext(
  provider: BaseGitProvider,
  detected: DetectedProvider,
  baseBranch: string,
): Promise<ProjectContext> {
  const results = await Promise.allSettled(
    CONTEXT_FILE_CANDIDATES.map((filePath) =>
      provider.fetchFileContent(detected, filePath, baseBranch),
    ),
  )

  const found: ContextFile[] = []

  results.forEach((result, i) => {
    const filePath = CONTEXT_FILE_CANDIDATES[i]
    if (!filePath) return
    if (result.status === 'fulfilled' && result.value !== null) {
      const content = result.value
      found.push({
        path: filePath,
        content,
        tokenEstimate: Math.ceil(content.length / 4),
      })
    }
  })

  if (found.length === 0) {
    logger.info('No project context files found', {
      owner: detected.owner,
      repo: detected.repo,
    })
    return { files: [], compiled: '', totalTokens: 0, truncated: false }
  }

  logger.info('Project context files found', { files: found.map((f) => f.path) })
  return compileContext(found)
}

function compileContext(files: ContextFile[]): ProjectContext {
  const budget = config.claude.maxContextTokens

  const sorted = [...files].sort((a, b) => {
    const isClaudeA = a.path === 'CLAUDE.md' || a.path === '.claude/CLAUDE.md'
    const isClaudeB = b.path === 'CLAUDE.md' || b.path === '.claude/CLAUDE.md'
    if (isClaudeA) return -1
    if (isClaudeB) return 1
    return a.tokenEstimate - b.tokenEstimate
  })

  let included: ContextFile | null = null

  for (const file of sorted) {
    if (!included && file.tokenEstimate <= budget) {
      included = file
      continue
    }

    logger.debug('Context file skipped', {
      path: file.path,
      tokens: file.tokenEstimate,
      reason: included ? 'single-context-file-limit' : 'over-budget',
      budget,
    })
  }

  if (!included) {
    logger.info('No project context file fit token budget', {
      budget,
      foundFiles: files.length,
      smallestFileTokens: Math.min(...files.map((file) => file.tokenEstimate)),
    })

    return { files: [], compiled: '', totalTokens: 0, truncated: files.length > 0 }
  }

  const compiled = `### ${included.path}\n\n${included.content}`

  logger.info('Compiled project context', {
    file: included.path,
    totalTokens: included.tokenEstimate,
    budget,
    skippedFiles: files.length - 1,
  })

  return {
    files: [included],
    compiled,
    totalTokens: included.tokenEstimate,
    truncated: files.length > 1,
  }
}
