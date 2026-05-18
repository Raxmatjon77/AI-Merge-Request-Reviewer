import { spawn } from 'child_process'
import { writeTempFile, removeTempFile } from '../utils/temp.js'
import { logger } from '../utils/logger.js'
import { TimeoutError } from '../types/index.js'
import type { PRDetails, ProcessedDiff, ReviewResult, ProjectContext } from '../types/index.js'
import { config } from '../config/index.js'
import { buildCacheKey, getCached, setCached } from '../utils/cache.js'

function buildPrompt(prDetails: PRDetails, diff: ProcessedDiff, context: ProjectContext, retry = false): string {
  const retryNote = retry
    ? '\nYour previous response was not valid JSON. Return ONLY the JSON object, nothing else.\n'
    : ''

  return `${retryNote}You are a senior code reviewer with full knowledge of this project's rules and architecture.

${context.compiled ? `## Project Rules & Conventions

${context.compiled}

---

` : ''}## Pull Request Information
Title: ${prDetails.title}
Author: ${prDetails.author}
Branch: ${prDetails.headBranch} → ${prDetails.baseBranch}
Description: ${prDetails.description || 'No description provided'}
Stats: ${diff.totalFiles} files changed, +${prDetails.additions} -${prDetails.deletions}
${diff.isTruncated ? `Note: Diff was truncated. Omitted files: ${diff.omittedFiles.join(', ')}` : ''}

---

## Diff
${diff.content}

---

## Review Instructions

Evaluate on TWO layers:

1. **Technical correctness** — bugs, security issues, performance problems, type safety, edge cases
2. **Project rule compliance** — does this code follow the conventions and architecture defined
   in the Project Rules section above?

For project rule violations:
- Set "type" to "project_rule"
- Set "rule" to the exact rule or line from the project context that was violated
- Severity: explicit prohibition in CLAUDE.md → "critical", convention → "major", suggestion → "minor"

If no project context was provided, set "projectRulesChecked" to false and review based on
general engineering best practices only.

Return ONLY a valid JSON object — no markdown, no explanation, no backticks:
{
  "verdict": "APPROVE" | "REQUEST_CHANGES" | "NEEDS_DISCUSSION",
  "score": <integer 1-10>,
  "summary": "<2-3 sentences: what this PR does and overall quality>",
  "projectRulesChecked": <true if project context was provided and applied, false otherwise>,
  "issues": [
    {
      "severity": "critical" | "major" | "minor",
      "type": "correctness" | "security" | "performance" | "project_rule",
      "file": "<filename or 'general'>",
      "line": <number or null>,
      "rule": "<exact rule from CLAUDE.md that was violated, or null>",
      "title": "<short issue title>",
      "description": "<specific explanation with suggested fix>"
    }
  ],
  "positives": ["<thing done well>"],
  "suggestions": ["<optional improvement not worth blocking the PR>"]
}`
}

function extractJson(raw: string): string {
  const fenceMatch = raw.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (fenceMatch) return fenceMatch[1]!.trim()
  return raw.trim()
}

function validateReviewResult(parsed: unknown): parsed is ReviewResult {
  if (!parsed || typeof parsed !== 'object') return false
  const r = parsed as Record<string, unknown>
  return (
    typeof r['verdict'] === 'string' &&
    ['APPROVE', 'REQUEST_CHANGES', 'NEEDS_DISCUSSION'].includes(r['verdict'] as string) &&
    typeof r['score'] === 'number' &&
    typeof r['summary'] === 'string' &&
    typeof r['projectRulesChecked'] === 'boolean' &&
    Array.isArray(r['issues']) &&
    Array.isArray(r['positives']) &&
    Array.isArray(r['suggestions'])
  )
}

async function spawnClaude(promptPath: string, timeoutMs: number): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const proc = spawn('claude', ['--print', '--dangerously-skip-permissions', '-p', promptPath], {
      env: { ...process.env },
    })

    let stdout = ''
    let stderr = ''
    let timedOut = false

    const timer = setTimeout(() => {
      timedOut = true
      proc.kill('SIGTERM')
      reject(new TimeoutError(`Claude Code subprocess timed out after ${timeoutMs}ms`))
    }, timeoutMs)

    proc.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString()
    })

    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })

    proc.on('close', (code) => {
      clearTimeout(timer)
      if (timedOut) return

      if (stderr) {
        logger.debug('Claude CLI stderr', { stderr: stderr.slice(0, 500) })
      }

      if (code === 0) {
        resolve(stdout.trim())
      } else {
        reject(new Error(`Claude exited with code ${code}. stderr: ${stderr.slice(0, 300)}`))
      }
    })

    proc.on('error', (err) => {
      clearTimeout(timer)
      if (!timedOut) {
        reject(new Error(`Failed to spawn claude: ${err.message}`))
      }
    })
  })
}

export async function reviewWithClaude(
  prDetails: PRDetails,
  diff: ProcessedDiff,
  context: ProjectContext,
): Promise<ReviewResult> {
  const cacheKey = buildCacheKey(prDetails.url, diff, context)
  const cached = getCached(cacheKey)
  if (cached) return cached

  const timeoutMs = config.claude.timeoutMs
  let promptPath: string | null = null

  try {
    // First attempt
    const prompt = buildPrompt(prDetails, diff, context, false)
    promptPath = await writeTempFile(prompt)

    let raw: string
    try {
      raw = await spawnClaude(promptPath, timeoutMs)
    } finally {
      if (promptPath) {
        await removeTempFile(promptPath)
        promptPath = null
      }
    }

    const jsonStr = extractJson(raw)
    let parsed: unknown
    try {
      parsed = JSON.parse(jsonStr)
    } catch {
      logger.warn('First Claude response was not valid JSON, retrying...')
      parsed = null
    }

    if (validateReviewResult(parsed)) {
      setCached(cacheKey, parsed)
      return parsed
    }

    // Retry with hint
    logger.warn('First attempt failed validation, running retry...')
    const retryPrompt = buildPrompt(prDetails, diff, context, true)
    let retryPath: string | null = null

    try {
      retryPath = await writeTempFile(retryPrompt)
      const retryRaw = await spawnClaude(retryPath, timeoutMs)
      const retryJson = extractJson(retryRaw)

      let retryParsed: unknown
      try {
        retryParsed = JSON.parse(retryJson)
      } catch {
        retryParsed = null
      }

      if (validateReviewResult(retryParsed)) {
        setCached(cacheKey, retryParsed)
        return retryParsed
      }

      // Both attempts failed — return fallback
      const fallbackSummary =
        typeof raw === 'string' ? raw.slice(0, 500) : 'Review could not be parsed.'
      return buildFallback(fallbackSummary)
    } finally {
      if (retryPath) await removeTempFile(retryPath)
    }
  } finally {
    if (promptPath) await removeTempFile(promptPath)
  }
}

function buildFallback(rawOutput: string): ReviewResult {
  return {
    verdict: 'NEEDS_DISCUSSION',
    score: 5,
    summary: rawOutput,
    projectRulesChecked: false,
    issues: [],
    positives: [],
    suggestions: [],
  }
}
