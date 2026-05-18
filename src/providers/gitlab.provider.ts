import axios, { type AxiosInstance } from 'axios'
import { BaseGitProvider } from './base.provider.js'
import { AuthError, NotFoundError, RateLimitError } from '../types/index.js'
import type { DetectedProvider, PRDetails, ChangedFile } from '../types/index.js'
import { config } from '../config/index.js'

interface GitLabMRResponse {
  title: string
  description: string | null
  author: { username: string }
  source_branch: string
  target_branch: string
  web_url: string
  changes_count: string | null
}

interface GitLabDiffEntry {
  old_path: string
  new_path: string
  diff: string
  new_file: boolean
  deleted_file: boolean
  renamed_file: boolean
}

interface GitLabChangesResponse {
  changes: Array<{
    old_path: string
    new_path: string
    new_file: boolean
    deleted_file: boolean
    renamed_file: boolean
    diff: string
  }>
}

export class GitLabProvider extends BaseGitProvider {
  private readonly client: AxiosInstance
  private readonly host: string

  constructor(host: string) {
    super()
    this.host = host
    const headers: Record<string, string> = {}
    if (config.gitlab.token) {
      headers['PRIVATE-TOKEN'] = config.gitlab.token
    }
    this.client = axios.create({
      baseURL: `https://${host}/api/v4`,
      headers,
      timeout: 15_000,
    })
  }

  private encodedPath(owner: string, repo: string): string {
    return encodeURIComponent(`${owner}/${repo}`)
  }

  async fetchDetails(p: DetectedProvider): Promise<PRDetails> {
    const path = this.encodedPath(p.owner, p.repo)
    const url = `/projects/${path}/merge_requests/${p.prNumber}`
    const mr = await this.request<GitLabMRResponse>(url)

    const changedFiles = await this.fetchChangedFiles(p)
    const additions = changedFiles.reduce((s, f) => s + f.additions, 0)
    const deletions = changedFiles.reduce((s, f) => s + f.deletions, 0)

    return {
      title: mr.title,
      description: mr.description ?? '',
      author: mr.author.username,
      headBranch: mr.source_branch,
      baseBranch: mr.target_branch,
      url: mr.web_url,
      additions,
      deletions,
      changedFilesCount: mr.changes_count ? parseInt(mr.changes_count, 10) : changedFiles.length,
      provider: 'gitlab',
    }
  }

  async fetchDiff(p: DetectedProvider): Promise<string> {
    const path = this.encodedPath(p.owner, p.repo)
    const url = `/projects/${path}/merge_requests/${p.prNumber}/diffs`
    const diffs = await this.request<GitLabDiffEntry[]>(url)

    return diffs
      .map((d) => {
        const header = `diff --git a/${d.old_path} b/${d.new_path}\n--- a/${d.old_path}\n+++ b/${d.new_path}`
        return `${header}\n${d.diff}`
      })
      .join('\n')
  }

  async fetchChangedFiles(p: DetectedProvider): Promise<ChangedFile[]> {
    const path = this.encodedPath(p.owner, p.repo)
    const url = `/projects/${path}/merge_requests/${p.prNumber}/changes`
    const data = await this.request<GitLabChangesResponse>(url)

    return data.changes.map((c) => {
      const additions = (c.diff.match(/^\+[^+]/gm) ?? []).length
      const deletions = (c.diff.match(/^-[^-]/gm) ?? []).length
      return {
        filename: c.new_path,
        additions,
        deletions,
        status: this.normalizeStatus(c),
      }
    })
  }

  async fetchFileContent(
    p: DetectedProvider,
    filePath: string,
    ref: string,
  ): Promise<string | null> {
    try {
      const encodedPath = encodeURIComponent(`${p.owner}/${p.repo}`)
      const encodedFile = encodeURIComponent(filePath)
      const res = await this.client.get<string>(
        `/projects/${encodedPath}/repository/files/${encodedFile}/raw`,
        { params: { ref }, responseType: 'text' },
      )
      return res.data
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 404) return null
      throw err
    }
  }

  private normalizeStatus(c: {
    new_file: boolean
    deleted_file: boolean
    renamed_file: boolean
  }): ChangedFile['status'] {
    if (c.new_file) return 'added'
    if (c.deleted_file) return 'deleted'
    if (c.renamed_file) return 'renamed'
    return 'modified'
  }

  private async request<T>(url: string, options: object = {}): Promise<T> {
    try {
      const res = await this.client.get<T>(url, options)
      return res.data
    } catch (err) {
      if (axios.isAxiosError(err)) {
        const status = err.response?.status
        if (status === 401 || status === 403) throw new AuthError('GitLab authentication failed')
        if (status === 404) throw new NotFoundError('GitLab MR not found')
        if (status === 429) throw new RateLimitError('GitLab rate limit exceeded')
      }
      throw err
    }
  }
}
