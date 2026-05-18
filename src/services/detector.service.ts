import type { DetectedProvider } from '../types/index.js'

export function detectProvider(rawUrl: string): DetectedProvider | null {
  let cleaned = rawUrl.trim()

  // Strip trailing slash, query string, and hash
  cleaned = cleaned.split('?')[0]!.split('#')[0]!.replace(/\/+$/, '')

  let url: URL
  try {
    url = new URL(cleaned)
  } catch {
    return null
  }

  const host = url.hostname
  const pathParts = url.pathname.split('/').filter(Boolean)

  // GitHub: github.com/{owner}/{repo}/pull/{number}
  if (host === 'github.com') {
    const pullIdx = pathParts.indexOf('pull')
    if (pullIdx === 2 && pathParts.length >= 4) {
      const prNumber = parseInt(pathParts[3]!, 10)
      if (!isNaN(prNumber)) {
        return {
          type: 'github',
          host,
          owner: pathParts[0]!,
          repo: pathParts[1]!,
          prNumber,
          originalUrl: rawUrl,
        }
      }
    }
    return null
  }

  // GitLab cloud or self-hosted: /-/merge_requests/{number} in path
  const mrIdx = pathParts.indexOf('merge_requests')
  if (mrIdx !== -1 && pathParts[mrIdx - 1] === '-') {
    const prNumber = parseInt(pathParts[mrIdx + 1] ?? '', 10)
    if (!isNaN(prNumber)) {
      // namespace may be multi-level; everything before /-/ is owner/repo
      const dashIdx = pathParts.indexOf('-')
      if (dashIdx < 2) return null

      const owner = pathParts.slice(0, dashIdx - 1).join('/')
      const repo = pathParts[dashIdx - 1]!

      return {
        type: 'gitlab',
        host,
        owner,
        repo,
        prNumber,
        originalUrl: rawUrl,
      }
    }
  }

  return null
}
