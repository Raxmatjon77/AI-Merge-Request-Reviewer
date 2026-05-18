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

  const included: ContextFile[] = []
  let remaining = budget

  for (const file of sorted) {
    if (file.tokenEstimate <= remaining) {
      included.push(file)
      remaining -= file.tokenEstimate
    } else {
      logger.debug('Context file skipped — over budget', {
        path: file.path,
        tokens: file.tokenEstimate,
        remainingBudget: remaining,
      })
    }
  }

  const compiled = included.map((f) => `### ${f.path}\n\n${f.content}`).join('\n\n---\n\n')

  return {
    files: included,
    compiled,
    totalTokens: budget - remaining,
    truncated: included.length < files.length,
  }
}
