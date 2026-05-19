import { spawn } from 'child_process'
import { readFile } from 'fs/promises'
import { tmpdir } from 'os'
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

  return `${retryNote}Review this PR for blocking correctness, security, performance, and project-rule issues. Be concise.

${context.compiled ? `Project rules:

${context.compiled}

---

` : ''}PR:
Title: ${prDetails.title}
Author: ${prDetails.author}
Branch: ${prDetails.headBranch} → ${prDetails.baseBranch}
Stats: ${diff.totalFiles} files changed, +${prDetails.additions} -${prDetails.deletions}
${diff.isTruncated ? `Diff truncated: ${diff.omittedFiles.length} files omitted.` : ''}

Diff:
${diff.content}

Return only JSON. Summary and suggestions must be one short sentence. Include only blocking or clearly useful issues. projectRulesChecked is ${context.compiled ? 'true' : 'false'}.
{
  "verdict": "APPROVE" | "REQUEST_CHANGES" | "NEEDS_DISCUSSION",
  "score": <integer 1-10>,
  "summary": "<one short sentence>",
  "projectRulesChecked": ${context.compiled ? 'true' : 'false'},
  "issues": [
    {
      "severity": "critical" | "major" | "minor",
      "type": "correctness" | "security" | "performance" | "project_rule",
      "file": "<filename or 'general'>",
      "line": <number or null>,
      "rule": "<exact rule from CLAUDE.md that was violated, or null>",
      "title": "<short headline>",
      "description": "<1-2 short sentences with impact first>"
    }
  ],
  "positives": [],
  "suggestions": ["<short non-blocking improvement>"]
}`
}

function estimateTokens(content: string): number {
  return Math.ceil(content.length / 4)
}

function extractJson(raw: string): string {
  const fenceMatch = raw.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (fenceMatch) return fenceMatch[1]!.trim()

  const trimmed = raw.trim()
  const firstBrace = trimmed.indexOf('{')
  const lastBrace = trimmed.lastIndexOf('}')
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1)
  }

  return trimmed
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
  const prompt = await readFile(promptPath, 'utf-8')

  return new Promise<string>((resolve, reject) => {
    const { ANTHROPIC_API_KEY: _apiKey, ...envWithoutKey } = process.env
    const proc = spawn('claude', ['--print', '--dangerously-skip-permissions'], {
      env: envWithoutKey,
      cwd: tmpdir(),
      stdio: ['pipe', 'pipe', 'pipe'],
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
        const output = [stderr, stdout].map((value) => value.trim()).filter(Boolean).join('\n')
        reject(new Error(`Claude exited with code ${code}. output: ${output.slice(0, 500) || 'no output'}`))
      }
    })

    proc.on('error', (err) => {
      clearTimeout(timer)
      if (!timedOut) {
        reject(new Error(`Failed to spawn claude: ${err.message}`))
      }
    })

    proc.stdin.end(prompt)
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
  logger.info('Cache miss — running Claude subprocess', { key: cacheKey })

  const timeoutMs = config.claude.timeoutMs
  let promptPath: string | null = null

  try {
    // First attempt
    const prompt = buildPrompt(prDetails, diff, context, false)
    logger.info('Claude prompt token estimate', {
      estimatedTokens: estimateTokens(prompt),
      diffTokens: diff.estimatedTokens,
      contextTokens: context.totalTokens,
      includedFiles: diff.includedFiles,
      omittedFiles: diff.omittedFiles.length,
      retryOnInvalidJson: config.claude.retryOnInvalidJson,
    })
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
      logger.warn('Claude response was not valid JSON')
      parsed = null
    }

    if (validateReviewResult(parsed)) {
      setCached(cacheKey, parsed)
      return parsed
    }

    if (!config.claude.retryOnInvalidJson) {
      logger.warn('Skipping Claude JSON retry to save tokens')
      return buildFallback(typeof raw === 'string' ? raw.slice(0, 500) : 'Review could not be parsed.')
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
