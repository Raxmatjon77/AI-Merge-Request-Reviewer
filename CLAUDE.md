# CLAUDE.md — PR Review Bot

## Project Overview

This is a **Telegram bot** that reviews GitHub and GitLab pull requests / merge requests.
It fetches diffs via REST API, spawns **Claude Code CLI as a subprocess** to review them,
and sends structured feedback back to Telegram via grammY.

The bot runs on a developer's local machine or a private server. It is a personal productivity
tool — not a public service.

---

## Architecture

```
Telegram message (PR/MR link)
        ↓
grammY bot handler (long polling)
        ↓
detector.service — parse URL → provider type + metadata
        ↓
Parallel:
  ├── provider.fetchDetails()       → PRDetails
  ├── provider.fetchDiff()          → raw diff string
  ├── provider.fetchChangedFiles()  → ChangedFile[]
  └── (after details) context.service.fetchProjectContext() → ProjectContext
        ↓
diff.service.processDiff()          → ProcessedDiff (filtered + truncated)
        ↓
cache.ts: buildCacheKey(url, diff, context) → check store
  HIT  → return cached ReviewResult immediately
  MISS → continue
        ↓
claude.service.reviewWithClaude()
  → write prompt + diff + context to temp file
  → spawn('claude', ['--print', '-p', promptPath])
  → capture stdout
  → parse JSON
  → setCached()
        ↓
formatter.service.formatReview()    → string[] (split at 4000 chars)
        ↓
grammY ctx.reply() for each message chunk
```

---

## Tech Stack

| Concern         | Tool                                                    |
| --------------- | ------------------------------------------------------- |
| Runtime         | Node.js 20+                                             |
| Language        | TypeScript 5, strict mode                               |
| Telegram        | grammY v1                                               |
| HTTP            | axios (15s timeout on all calls)                        |
| AI              | Claude Code CLI subprocess (`claude --print -p file`) |
| Config          | dotenv                                                  |
| Process manager | PM2 (config only, not installed by bot)                 |

**No Anthropic SDK.** Claude is only invoked via subprocess.

---

## Project Structure

```
src/
├── bot/
│   ├── index.ts                    # Bot setup, middleware, launch
│   └── handlers/
│       ├── message.handler.ts      # URL detection + review orchestration
│       └── command.handler.ts      # /start /help /status
├── providers/
│   ├── base.provider.ts            # Abstract base class
│   ├── github.provider.ts          # GitHub REST API v3
│   └── gitlab.provider.ts          # GitLab REST API v4 (cloud + self-hosted)
├── services/
│   ├── detector.service.ts         # URL → DetectedProvider
│   ├── diff.service.ts             # Fetch, filter, truncate diff
│   ├── context.service.ts          # Fetch CLAUDE.md + project context files
│   ├── claude.service.ts           # Spawn subprocess, build prompt, parse result
│   └── formatter.service.ts        # ReviewResult → Telegram HTML strings
├── config/
│   └── index.ts                    # Env loading + startup validation
├── types/
│   └── index.ts                    # All shared interfaces + custom error classes
└── utils/
    ├── logger.ts                   # Timestamp-prefixed logger
    ├── cache.ts                    # In-memory review cache (diff+context hash keyed)
    └── temp.ts                     # Temp file create/cleanup helpers
```

---

## Core Conventions

### TypeScript

* `strict: true` — no exceptions
* Zero `any` types — if you don't know the type, model it properly
* All interfaces live in `types/index.ts` — never define ad-hoc types inline in service files
* Use `import type` for type-only imports
* File extensions in imports must be `.js` (NodeNext module resolution compiles TS → JS)

### Error Handling

* Every async operation has try/catch with meaningful context in the error log
* Custom error classes are defined in `types/index.ts`: `NotFoundError`, `AuthError`, `RateLimitError`, `TimeoutError`
* Throw typed errors from providers, catch and map to user messages in `message.handler.ts`
* Users never see raw stack traces or internal error messages
* `mapErrorToUserMessage(err)` in message handler is the single mapping point — add new cases there

### Logging

* Use `logger` utility from `utils/logger.ts` everywhere — never `console.log` in production paths
* Log levels: `info` for flow milestones, `debug` for internals (cache hits, token estimates), `error` for failures
* Always include a context object as second arg: `logger.info('Cache hit', { key, prUrl })`

### Async Patterns

* Use `Promise.all` for independent parallel operations — never sequential awaits for things that can run together
* Exception: `fetchDetails` must complete before `fetchProjectContext` (need `baseBranch`)
* All network calls use the 15s axios timeout defined at client construction — never override per-call

### Temp Files

* All temp files go to `os.tmpdir()` with `pr-review-{uuid}.md` naming
* Always cleaned up in `finally` blocks — never rely on process exit
* `utils/temp.ts` is the only place that creates or deletes temp files

---

## Token Budget Rules

These are hard constraints — do not change without updating this file:

| Budget              | Value   | Config key             |
| ------------------- | ------- | ---------------------- |
| Diff max tokens     | 12,000  | `MAX_DIFF_TOKENS`    |
| Context max tokens  | 3,000   | `MAX_CONTEXT_TOKENS` |
| Total prompt budget | ~15,000 | sum of above           |

**Diff filtering — always skip these files entirely:**

```
package-lock.json, yarn.lock, pnpm-lock.yaml
*.min.js, *.min.css, *.map, *.snap
dist/, build/, .next/, coverage/, __pycache__/
*.generated.ts, *.pb.go, *.pb.ts
```

**Context file priority order** (first match wins budget):

```
CLAUDE.md → .claude/CLAUDE.md → CONTRIBUTING.md →
.github/CONTRIBUTING.md → docs/architecture.md →
docs/ARCHITECTURE.md → docs/conventions.md →
docs/coding-standards.md → .cursorrules
```

Never truncate a context file mid-content — either include it fully or skip it entirely.

---

## Cache Rules

* Cache key: `sha256(diff.content).slice(0,12) + '::' + sha256(context.compiled).slice(0,8)`
* TTL: 24 hours
* Cache is in-memory — resets on bot restart
* Same PR link + same diff + same CLAUDE.md = cache hit = zero Claude subprocess cost
* New commits pushed to PR = diff changes = new hash = cache miss = fresh review

---

## Provider Rules

### GitHub

* Base: `https://api.github.com`
* Diff endpoint: `GET /repos/{owner}/{repo}/pulls/{number}` with `Accept: application/vnd.github.v3.diff`
* File content: `GET /repos/{owner}/{repo}/contents/{path}?ref={branch}` with `Accept: application/vnd.github.v3.raw`
* Auth: `Authorization: Bearer {GITHUB_TOKEN}` — omit header entirely if token not set

### GitLab

* Base: `https://{host}/api/v4` — supports self-hosted via dynamic host from URL
* Project path: always `encodeURIComponent('owner/repo')` — e.g. `myorg%2Fmyrepo`
* File content: `GET /projects/{encoded}/repository/files/{encoded_path}/raw?ref={branch}`
* Auth: `PRIVATE-TOKEN: {GITLAB_TOKEN}` header

### Self-hosted GitLab detection

URL path contains `/-/merge_requests/{number}` → treat as GitLab, extract host from URL hostname.

---

## Subprocess Rules

Claude Code CLI is the only way the bot calls Claude — never add Anthropic SDK.

```typescript
spawn('claude', ['--print', '-p', promptPath], {
  env: { ...process.env },
  timeout: 120_000,
})
```

* `--print` — non-interactive, prints result to stdout and exits
* `-p` — path to prompt file
* stdout → review result
* stderr → logged at debug level, never shown to user
* exit code non-zero → throw with stderr content
* timeout → `proc.kill('SIGTERM')` → throw `TimeoutError`

JSON parsing: strip markdown fences if present, then `JSON.parse`. On failure, retry once
with stricter prompt appended. Second failure → fallback `ReviewResult` with raw output as summary.

---

## Telegram / grammY Rules

* Long polling only — no webhook, no HTTP server
* Parse mode: always `HTML` — never `Markdown` (escaping is fragile)
* Max message length: 4000 chars (conservative under 4096 limit) — split at section boundaries
* Never split mid-issue when chunking messages
* Whitelist middleware runs before all handlers — if `ALLOWED_CHAT_IDS` is set, reject others
* `ctx.api.deleteMessage()` to remove status messages after review completes
* Status messages are edited/replaced during flow — user sees progress, not multiple messages

---

## Review Output Schema

```typescript
interface ReviewResult {
  verdict: 'APPROVE' | 'REQUEST_CHANGES' | 'NEEDS_DISCUSSION'
  score: number                  // 1-10
  summary: string                // 2-3 sentences
  projectRulesChecked: boolean   // true if CLAUDE.md was found and applied
  issues: ReviewIssue[]
  positives: string[]
  suggestions: string[]
}

interface ReviewIssue {
  severity: 'critical' | 'major' | 'minor'
  type: 'correctness' | 'security' | 'performance' | 'project_rule'
  file: string
  line: number | null
  rule: string | null            // exact CLAUDE.md rule violated, or null
  title: string
  description: string
}
```

Verdict emojis in formatter: `APPROVE` → ✅ · `REQUEST_CHANGES` → ❌ · `NEEDS_DISCUSSION` → 🤔

---

## Environment Variables

| Variable               | Required | Default | Purpose                                           |
| ---------------------- | -------- | ------- | ------------------------------------------------- |
| `TELEGRAM_BOT_TOKEN` | ✅       | —      | grammY bot token from BotFather                   |
| `ANTHROPIC_API_KEY`  | ❌       | —      | Not used — Claude runs via CLI subprocess        |
| `GITHUB_TOKEN`       | ❌       | —      | GitHub PAT for private repos + higher rate limits |
| `GITLAB_TOKEN`       | ❌       | —      | GitLab PAT for private repos                      |
| `ALLOWED_CHAT_IDS`   | ❌       | (all)   | Comma-separated chat IDs to whitelist             |
| `CLAUDE_TIMEOUT_MS`  | ❌       | 120000  | Subprocess timeout in ms                          |
| `MAX_DIFF_TOKENS`    | ❌       | 12000   | Max estimated tokens for diff                     |
| `MAX_CONTEXT_TOKENS` | ❌       | 3000    | Max estimated tokens for project context          |

---

## What NOT to Do

* Do NOT add `@anthropic-ai/sdk` — Claude is subprocess only
* Do NOT use `console.log` anywhere — use `logger`
* Do NOT define interfaces outside `types/index.ts`
* Do NOT truncate context files mid-content
* Do NOT call `fetchProjectContext` before `fetchDetails` resolves (need `baseBranch`)
* Do NOT swallow errors silently — always log with context
* Do NOT use Markdown parse mode in Telegram replies — HTML only
* Do NOT skip the `finally` cleanup for temp files
* Do NOT introduce shared mutable state between concurrent reviews (except the cache Map and review counter)
* Do NOT add new dependencies without checking if Node.js builtins or existing deps cover it

---

## Adding a New Feature — Checklist

1. If new data shape needed → add interface to `types/index.ts` first
2. If new env var needed → add to `config/index.ts` + `.env.example` + this file's env table
3. If new provider API call → add abstract method to `base.provider.ts`, implement in both providers
4. If new service → follow existing service pattern: pure functions, typed inputs/outputs, logger calls, no direct config import except through function params
5. Run `npm run typecheck` before considering anything done
