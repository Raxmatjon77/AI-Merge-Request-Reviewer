import type { CommandContext, Context } from 'grammy'
import { spawn } from 'child_process'
import { logger } from '../../utils/logger.js'
import { getCacheSize } from '../../utils/cache.js'

let startTime = Date.now()
export let reviewCounter = 0

export function incrementReviewCounter(): void {
  reviewCounter++
}

export function resetStartTime(): void {
  startTime = Date.now()
}

function formatUptime(ms: number): string {
  const seconds = Math.floor(ms / 1000)
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)

  if (days > 0) return `${days}d ${hours % 24}h ${minutes % 60}m`
  if (hours > 0) return `${hours}h ${minutes % 60}m ${seconds % 60}s`
  if (minutes > 0) return `${minutes}m ${seconds % 60}s`
  return `${seconds}s`
}

async function getClaudeVersion(): Promise<string> {
  return new Promise((resolve) => {
    const proc = spawn('claude', ['--version'], { timeout: 10_000 })
    let output = ''

    proc.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString()
    })

    proc.on('close', () => {
      resolve(output.trim() || 'unknown')
    })

    proc.on('error', () => {
      resolve('not found in PATH')
    })
  })
}

const SUPPORTED_FORMATS = `<b>Supported formats:</b>
• https://github.com/owner/repo/pull/123
• https://gitlab.com/owner/repo/-/merge_requests/456
• Self-hosted GitLab URLs with <code>/-/merge_requests/</code> pattern`

export async function handleStart(ctx: CommandContext<Context>): Promise<void> {
  await ctx.reply(
    `👋 <b>PR Review Bot</b>

Send me a GitHub PR or GitLab MR link and I'll review it using Claude Code.

${SUPPORTED_FORMATS}

Powered by Claude Code CLI 🤖`,
    { parse_mode: 'HTML' },
  )
}

export async function handleHelp(ctx: CommandContext<Context>): Promise<void> {
  await ctx.reply(
    `👋 <b>PR Review Bot — Help</b>

Send me a GitHub PR or GitLab MR link and I'll review it using Claude Code.

${SUPPORTED_FORMATS}

<b>Token setup:</b>
To review private repos, add tokens to your <code>.env</code>:
• <code>GITHUB_TOKEN</code> — GitHub Personal Access Token
• <code>GITLAB_TOKEN</code> — GitLab Personal Access Token

<b>Chat whitelisting:</b>
Set <code>ALLOWED_CHAT_IDS</code> in <code>.env</code> to restrict access.

Powered by Claude Code CLI 🤖`,
    { parse_mode: 'HTML' },
  )
}

export async function handleStatus(ctx: CommandContext<Context>): Promise<void> {
  const uptime = formatUptime(Date.now() - startTime)

  let claudeVersion = 'checking...'
  try {
    claudeVersion = await getClaudeVersion()
  } catch (err) {
    logger.warn('Could not get Claude version', { error: err })
    claudeVersion = 'unavailable'
  }

  await ctx.reply(
    `📊 <b>Bot Status</b>

⏱ <b>Uptime:</b> ${uptime}
🔍 <b>Reviews this session:</b> ${reviewCounter}
💾 <b>Cache entries:</b> ${getCacheSize()}
🤖 <b>Claude Code version:</b> <code>${claudeVersion}</code>`,
    { parse_mode: 'HTML' },
  )
}
