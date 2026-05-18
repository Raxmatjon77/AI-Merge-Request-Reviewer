import type { PRDetails, ReviewResult, ReviewIssue } from '../types/index.js'

const VERDICT_EMOJI: Record<ReviewResult['verdict'], string> = {
  APPROVE: '✅',
  REQUEST_CHANGES: '❌',
  NEEDS_DISCUSSION: '🤔',
}

const SEVERITY_PREFIX: Record<ReviewIssue['severity'], string> = {
  critical: '[🚨]',
  major: '[⚠️]',
  minor: '[💡]',
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export function formatReview(pr: PRDetails, review: ReviewResult): string[] {
  const verdictEmoji = VERDICT_EMOJI[review.verdict]
  const sections: string[] = []

  // 1. Compact header
  sections.push(
    `📋 <b>${escapeHtml(pr.title)}</b>\n` +
    `👤 ${escapeHtml(pr.author)} · <code>${escapeHtml(pr.headBranch)}</code> → <code>${escapeHtml(pr.baseBranch)}</code>  ⭐ ${review.score}/10`,
  )

  // 2. Summary
  if (review.summary) {
    sections.push(escapeHtml(review.summary))
  }

  // 3. Project rules badge — only shown when applied
  if (review.projectRulesChecked) {
    sections.push('📐 <i>Project rules applied</i>')
  }

  // 4. Issues — flat numbered list across all severities
  if (review.issues.length > 0) {
    const lines = review.issues.map((issue, i) => {
      const loc = issue.line ? `${issue.file}:${issue.line}` : issue.file
      let text =
        `${i + 1}. ${SEVERITY_PREFIX[issue.severity]} <b>${escapeHtml(issue.title)}</b> · <code>${escapeHtml(loc)}</code>\n` +
        `   ${escapeHtml(issue.description)}`
      if (issue.type === 'project_rule' && issue.rule) {
        text += `\n   📌 <i>Rule: "${escapeHtml(issue.rule)}"</i>`
      }
      return text
    })
    sections.push(`⚠️ <b>Issues (${review.issues.length})</b>\n${lines.join('\n')}`)
  }

  // 5. Suggestions — numbered
  if (review.suggestions.length > 0) {
    const lines = review.suggestions.map((s, i) => `${i + 1}. ${escapeHtml(s)}`)
    sections.push(`💡 <b>Suggestions (${review.suggestions.length})</b>\n${lines.join('\n')}`)
  }

  // 6. Verdict at end
  sections.push(`${verdictEmoji} <b>${review.verdict}</b>`)

  return splitMessages(sections)
}

function splitMessages(sections: string[]): string[] {
  const MAX_LENGTH = 4000
  const messages: string[] = []
  let current = ''

  for (const section of sections) {
    const separator = current ? '\n\n' : ''
    const candidate = current + separator + section

    if (candidate.length <= MAX_LENGTH) {
      current = candidate
    } else {
      // Section itself may exceed limit — hard split it
      if (section.length > MAX_LENGTH) {
        if (current) {
          messages.push(current)
          current = ''
        }
        // Chunk large section
        let remaining = section
        while (remaining.length > 0) {
          messages.push(remaining.slice(0, MAX_LENGTH))
          remaining = remaining.slice(MAX_LENGTH)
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
