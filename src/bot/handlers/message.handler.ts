import type { Context } from 'grammy'
import type { Message } from 'grammy/types'
import { detectProvider } from '../../services/detector.service.js'
import { fetchProjectContext } from '../../services/context.service.js'
import { GitHubProvider } from '../../providers/github.provider.js'
import { GitLabProvider } from '../../providers/gitlab.provider.js'
import { processDiff } from '../../services/diff.service.js'
import { reviewWithClaude } from '../../services/claude.service.js'
import { formatReview } from '../../services/formatter.service.js'
import { logger } from '../../utils/logger.js'
import { incrementReviewCounter } from './command.handler.js'
import {
  NotFoundError,
  AuthError,
  RateLimitError,
  TimeoutError,
} from '../../types/index.js'
import type { DetectedProvider } from '../../types/index.js'
import { BaseGitProvider } from '../../providers/base.provider.js'

function getProvider(detected: DetectedProvider): BaseGitProvider {
  if (detected.type === 'github') {
    return new GitHubProvider()
  }
  return new GitLabProvider(detected.host)
}

function mapErrorToUserMessage(err: unknown): string {
  if (err instanceof NotFoundError) {
    return 'PR not found. Is the repo private? Add a token to config.'
  }
  if (err instanceof AuthError) {
    return 'Authentication failed. Check your GitHub/GitLab token.'
  }
  if (err instanceof RateLimitError) {
    return 'API rate limit hit. Add a token or wait a few minutes.'
  }
  if (err instanceof TimeoutError) {
    return 'Claude Code took too long. Try again or check a smaller PR.'
  }
  if (err instanceof Error && err.message.includes('Not logged in')) {
    return 'Claude Code is not logged in. Run Claude Code login on this machine, then retry.'
  }
  return 'Something went wrong. Check bot logs.'
}

async function editOrReply(
  ctx: Context,
  statusMsg: Message,
  text: string,
): Promise<void> {
  try {
    await ctx.api.editMessageText(
      statusMsg.chat.id,
      statusMsg.message_id,
      text,
    )
  } catch {
    await ctx.reply(text)
  }
}

export async function handleMessage(ctx: Context): Promise<void> {
  const text = ctx.message?.text ?? ''

  const urlMatch = text.match(/https?:\/\/[^\s]+/)
  if (!urlMatch) return

  const url = urlMatch[0]
  const detected = detectProvider(url)

  if (!detected) {
    await ctx.reply('❓ URL not recognized. Send a GitHub PR or GitLab MR link.')
    return
  }

  const statusMsg = await ctx.reply('⏳ Fetching PR details...')

  try {
    const provider = getProvider(detected)

    // Step 1: fetch PR metadata first — need baseBranch before fetching context
    const details = await provider.fetchDetails(detected)

    // Step 2: fetch diff, files, and project context in parallel
    await editOrReply(ctx, statusMsg, '⏳ Fetching diff and project context...')
    const [rawDiff, changedFiles, context] = await Promise.all([
      provider.fetchDiff(detected),
      provider.fetchChangedFiles(detected),
      fetchProjectContext(provider, detected, details.baseBranch),
    ])

    const contextNote = context.files.length > 0
      ? `📐 Context: ${context.files.map((f) => f.path).join(', ')}`
      : '📋 No project rules found'

    await editOrReply(ctx, statusMsg, `🔍 Running Claude Code review...\n${contextNote}`)

    const diff = await processDiff(rawDiff, changedFiles)

    const review = await reviewWithClaude(details, diff, context)

    const messages = formatReview(details, review)
    for (const msg of messages) {
      await ctx.reply(msg, { parse_mode: 'HTML' })
    }

    await ctx.api.deleteMessage(statusMsg.chat.id, statusMsg.message_id)

    incrementReviewCounter()

    logger.info('Review completed', {
      url,
      verdict: review.verdict,
      score: review.score,
      filesIncluded: diff.includedFiles,
      truncated: diff.isTruncated,
    })
  } catch (err) {
    const userMessage = mapErrorToUserMessage(err)
    await editOrReply(ctx, statusMsg, `❌ ${userMessage}`)
    logger.error('Review failed', { url, error: err instanceof Error ? err.message : String(err) })
  }
}
