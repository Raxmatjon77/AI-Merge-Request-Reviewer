import 'dotenv/config'

function requireEnv(key: string): string {
  const val = process.env[key]
  if (!val) {
    console.error(`[FATAL] Missing required env var: ${key}`)
    process.exit(1)
  }
  return val
}

export const config = {
  telegram: {
    botToken: requireEnv('TELEGRAM_BOT_TOKEN'),
    allowedChatIds: process.env.ALLOWED_CHAT_IDS
      ? process.env.ALLOWED_CHAT_IDS.split(',').map(Number)
      : [],
  },
  github: {
    token: process.env.GITHUB_TOKEN,
  },
  gitlab: {
    token: process.env.GITLAB_TOKEN,
  },
  claude: {
    timeoutMs:        Number(process.env.CLAUDE_TIMEOUT_MS)  || 120_000,
    maxDiffTokens:    Number(process.env.MAX_DIFF_TOKENS)     || 5_000,
    maxContextTokens: Number(process.env.MAX_CONTEXT_TOKENS)  || 1_000,
    reviewMode:       process.env.REVIEW_MODE                 || 'balanced',
    retryOnInvalidJson: process.env.CLAUDE_RETRY_ON_INVALID_JSON === 'true',
  },
}
