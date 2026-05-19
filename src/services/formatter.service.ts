import type { PRDetails, ReviewResult, ReviewIssue } from '../types/index.js'

const MAX_MESSAGE_LENGTH = 4000
const MAX_SUMMARY_CHARS = 320
const MAX_ISSUE_TITLE_CHARS = 120
const MAX_ISSUE_DESCRIPTION_CHARS = 260
const MAX_SUGGESTION_CHARS = 220

const VERDICT_LABEL: Record<ReviewResult['verdict'], string> = {
  APPROVE: '✅ Looks good',
  REQUEST_CHANGES: '⚠️ Needs changes',
  NEEDS_DISCUSSION: '⚠️ Needs discussion',
}

const IMPORTANT_SEVERITY_LABEL: Partial<Record<ReviewIssue['severity'], string>> = {
  critical: 'Critical',
  major: 'Major',
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export function formatReview(pr: PRDetails, review: ReviewResult): string[] {
  const summary = compactText(review.summary, 1, MAX_SUMMARY_CHARS) || 'No summary provided.'
  const branchLine = `<code>${escapeHtml(pr.headBranch)}</code> -&gt; <code>${escapeHtml(pr.baseBranch)}</code>`
  const sections = [
    `📋 <b>Summary:</b> ${escapeHtml(summary)}\n${branchLine}`,
    `🔍 <b>Issues:</b>\n${formatIssues(review.issues)}`,
    `💡 <b>Suggestions:</b>\n${formatSuggestions(review.suggestions)}`,
    `Verdict: ${escapeHtml(formatVerdict(review))}`,
  ]

  return splitMessages(sections)
}

function formatIssues(issues: ReviewIssue[]): string {
  if (issues.length === 0) return '- None found'

  return issues.map((issue) => `- ${formatIssue(issue)}`).join('\n')
}

function formatIssue(issue: ReviewIssue): string {
  const label = IMPORTANT_SEVERITY_LABEL[issue.severity]
  const title = compactText(issue.title, 1, MAX_ISSUE_TITLE_CHARS)
  const description = compactText(issue.description, 2, MAX_ISSUE_DESCRIPTION_CHARS)
  const text = [title, description].filter(Boolean).join(' - ')

  if (label) {
    return `${label}: ${escapeHtml(text)}`
  }

  return escapeHtml(text)
}

function formatSuggestions(suggestions: string[]): string {
  if (suggestions.length === 0) return '- None'
  return suggestions
    .map((suggestion) => `- ${escapeHtml(compactText(suggestion, 1, MAX_SUGGESTION_CHARS))}`)
    .join('\n')
}

function formatVerdict(review: ReviewResult): string {
  if (
    review.verdict === 'REQUEST_CHANGES' &&
    review.issues.some((issue) => issue.severity === 'critical' || issue.severity === 'major')
  ) {
    return '🔴 Major issues'
  }

  return VERDICT_LABEL[review.verdict]
}

function compactText(text: string, maxSentences: number, maxChars: number): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (!normalized) return ''

  const sentences = normalized.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [normalized]
  const sentenceLimited = sentences.slice(0, maxSentences).map((sentence) => sentence.trim()).join(' ')

  if (sentenceLimited.length <= maxChars) return sentenceLimited

  const truncated = sentenceLimited.slice(0, maxChars - 3)
  const lastSpace = truncated.lastIndexOf(' ')
  if (lastSpace > Math.floor(maxChars * 0.6)) {
    return `${truncated.slice(0, lastSpace)}...`
  }
  return `${truncated}...`
}

function splitMessages(sections: string[]): string[] {
  const messages: string[] = []
  let current = ''

  for (const section of sections) {
    const separator = current ? '\n\n' : ''
    const candidate = current + separator + section

    if (candidate.length <= MAX_MESSAGE_LENGTH) {
      current = candidate
    } else {
      if (section.length > MAX_MESSAGE_LENGTH) {
        if (current) {
          messages.push(current)
          current = ''
        }
        let remaining = section
        while (remaining.length > 0) {
          messages.push(remaining.slice(0, MAX_MESSAGE_LENGTH))
          remaining = remaining.slice(MAX_MESSAGE_LENGTH)
        }
      } else {
        if (current) messages.push(current)
        current = section
      }
    }
  }

  if (current) messages.push(current)
  return messages
}
