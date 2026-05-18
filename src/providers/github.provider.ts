import axios, { type AxiosInstance } from 'axios'
import { BaseGitProvider } from './base.provider.js'
import { AuthError, NotFoundError, RateLimitError } from '../types/index.js'
import type { DetectedProvider, PRDetails, ChangedFile } from '../types/index.js'
import { config } from '../config/index.js'

interface GitHubPRResponse {
  title: string
  body: string | null
  user: { login: string }
  head: { ref: string }
  base: { ref: string }
  html_url: string
  changed_files: number
  additions: number
  deletions: number
}

interface GitHubFileResponse {
  filename: string
  additions: number
  deletions: number
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'changed' | 'unchanged'
}

export class GitHubProvider extends BaseGitProvider {
  private readonly client: AxiosInstance

  constructor() {
    super()
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github.v3+json',
      'X-GitHub-Api-Version': '2022-11-28',
    }
    if (config.github.token) {
      headers['Authorization'] = `Bearer ${config.github.token}`
    }
    this.client = axios.create({
      baseURL: 'https://api.github.com',
      headers,
      timeout: 15_000,
    })
  }

  async fetchDetails(p: DetectedProvider): Promise<PRDetails> {
    const url = `/repos/${p.owner}/${p.repo}/pulls/${p.prNumber}`
    const res = await this.request<GitHubPRResponse>(url)
    const pr = res.data

    return {
      title: pr.title,
      description: pr.body ?? '',
      author: pr.user.login,
      headBranch: pr.head.ref,
      baseBranch: pr.base.ref,
      url: pr.html_url,
      additions: pr.additions,
      deletions: pr.deletions,
      changedFilesCount: pr.changed_files,
      provider: 'github',
    }
  }

  async fetchDiff(p: DetectedProvider): Promise<string> {
    const url = `/repos/${p.owner}/${p.repo}/pulls/${p.prNumber}`
    const res = await this.request<string>(url, {
      headers: { Accept: 'application/vnd.github.v3.diff' },
      responseType: 'text',
    })
    return res.data
  }

  async fetchChangedFiles(p: DetectedProvider): Promise<ChangedFile[]> {
    const files: ChangedFile[] = []
    let page = 1

    while (true) {
      const url = `/repos/${p.owner}/${p.repo}/pulls/${p.prNumber}/files`
      const res = await this.request<GitHubFileResponse[]>(url, {
        params: { per_page: 100, page },
      })

      const batch = res.data
      for (const f of batch) {
        files.push({
          filename: f.filename,
          additions: f.additions,
          deletions: f.deletions,
          status: this.normalizeStatus(f.status),
        })
      }

      const linkHeader = res.headers['link'] as string | undefined
      if (!linkHeader || !linkHeader.includes('rel="next"') || batch.length < 100) break
      page++
    }

    return files
  }

  async fetchFileContent(
    p: DetectedProvider,
    filePath: string,
    ref: string,
  ): Promise<string | null> {
    try {
      const res = await this.client.get<string>(
        `/repos/${p.owner}/${p.repo}/contents/${filePath}`,
        {
          headers: { Accept: 'application/vnd.github.v3.raw' },
          params: { ref },
          responseType: 'text',
        },
      )
      return res.data
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 404) return null
      throw err
    }
  }

  private normalizeStatus(
    s: GitHubFileResponse['status'],
  ): ChangedFile['status'] {
    if (s === 'added') return 'added'
    if (s === 'deleted') return 'deleted'
    if (s === 'renamed') return 'renamed'
    return 'modified'
  }

  private async request<T>(
    url: string,
    options: object = {},
  ): Promise<{ data: T; headers: Record<string, string> }> {
    try {
      const res = await this.client.get<T>(url, options)
      return { data: res.data, headers: res.headers as Record<string, string> }
    } catch (err) {
      if (axios.isAxiosError(err)) {
        const status = err.response?.status
        if (status === 401 || status === 403) throw new AuthError('GitHub authentication failed')
        if (status === 404) throw new NotFoundError('GitHub PR not found')
        if (status === 429) {
          const reset = err.response?.headers['x-ratelimit-reset']
          throw new RateLimitError('GitHub rate limit exceeded', reset ? Number(reset) : undefined)
        }
      }
      throw err
    }
  }
}
