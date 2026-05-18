# PR Review Bot

A Telegram bot that reviews GitHub PRs and GitLab MRs by spawning Claude Code CLI as a subprocess and returning structured feedback.

## Architecture

```
Telegram message (PR link)
        │
        ▼
   Grammy.js bot
        │
        ▼
  detectProvider()
  (GitHub / GitLab)
        │
        ▼
  Provider API calls
  ┌─────────────────────────┐
  │ fetchDetails()          │
  │ fetchDiff()             │  ──► raw diff + PR metadata
  │ fetchChangedFiles()     │
  └─────────────────────────┘
        │
        ▼
   processDiff()
   (filter, sort, truncate to 12K tokens)
        │
        ▼
  reviewWithClaude()
  ┌─────────────────────────┐
  │ 1. Build prompt string  │
  │ 2. Write to temp file   │
  │ 3. spawn('claude',      │
  │      ['--print',        │
  │       '-p', promptFile])│
  │ 4. Capture stdout       │
  │ 5. Parse JSON           │
  │ 6. Delete temp file     │
  └─────────────────────────┘
        │
        ▼
  formatReview()
  (Telegram HTML, split if > 4000 chars)
        │
        ▼
  Grammy sends messages
```

## Prerequisites

- **Node.js 20+**
- **Claude Code CLI** installed globally:
  ```bash
  npm install -g @anthropic-ai/claude-code
  ```
- Claude authenticated:
  ```bash
  claude auth
  ```
- Verify installation:
  ```bash
  claude --version
  ```

## Setup

1. Clone the repository:
   ```bash
   git clone <repo-url>
   cd pr-review-bot
   ```

2. Install dependencies:
   ```bash
   npm install
   ```

3. Copy and configure environment variables:
   ```bash
   cp .env.example .env
   ```
   Then edit `.env` with your values.

## Creating a Telegram Bot

1. Open Telegram and message [@BotFather](https://t.me/BotFather)
2. Send `/newbot`
3. Follow prompts to choose a name and username
4. Copy the token and set it as `TELEGRAM_BOT_TOKEN` in `.env`

## Getting GitHub/GitLab Tokens

**GitHub Personal Access Token:**
1. Go to GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens
2. Create token with `Pull requests: Read` permission on the target repos
3. Set as `GITHUB_TOKEN` in `.env`

**GitLab Personal Access Token:**
1. Go to GitLab → User Settings → Access Tokens
2. Create token with `read_api` scope
3. Set as `GITLAB_TOKEN` in `.env`

## Running

**Development (with hot reload):**
```bash
npm run dev
```

**Production:**
```bash
npm run build
npm start
```

## PM2 Deployment

```bash
# Build first
npm run build

# Start with PM2
pm2 start pm2.config.cjs

# View logs
pm2 logs pr-review-bot

# Save PM2 process list for reboot persistence
pm2 save
pm2 startup
```

## Supported URL Formats

| Platform | Example |
|---|---|
| GitHub PR | `https://github.com/owner/repo/pull/123` |
| GitLab MR (cloud) | `https://gitlab.com/owner/repo/-/merge_requests/456` |
| GitLab MR (self-hosted) | `https://gitlab.company.com/group/repo/-/merge_requests/789` |
| GitLab nested namespace | `https://gitlab.com/group/subgroup/repo/-/merge_requests/1` |

## Troubleshooting

**`claude: command not found`**
- Ensure Claude Code is installed: `npm install -g @anthropic-ai/claude-code`
- Check your PATH: `which claude`
- On some systems you may need to restart your terminal or add npm global bin to PATH

**Rate limit errors**
- Add `GITHUB_TOKEN` or `GITLAB_TOKEN` to `.env` — unauthenticated API calls have much lower limits
- GitHub unauthenticated: 60 req/hour. With token: 5000 req/hour

**Large diff truncated**
- The bot limits diff size to ~12,000 tokens by default
- Increase `MAX_DIFF_TOKENS` in `.env` (review quality may degrade with very large diffs)
- Lock files, minified files, and generated files are always excluded automatically

**Review timeout**
- Default timeout is 120 seconds
- For large diffs, increase `CLAUDE_TIMEOUT_MS` in `.env`
- Consider reducing `MAX_DIFF_TOKENS` to send less content to Claude

**Bot not responding in group chats**
- Make sure the bot has permission to read messages in the group
- If using `ALLOWED_CHAT_IDS`, add the group chat ID (use `/status` to find it, or forward a message to @userinfobot)
