export interface DetectedProvider {
  type: 'github' | 'gitlab'
  host: string
  owner: string
  repo: string
  prNumber: number
  originalUrl: string
}

export interface PRDetails {
  title: string
  description: string
  author: string
  headBranch: string
  baseBranch: string
  url: string
  additions: number
  deletions: number
  changedFilesCount: number
  provider: 'github' | 'gitlab'
}

export interface ChangedFile {
  filename: string
  additions: number
  deletions: number
  status: 'added' | 'modified' | 'deleted' | 'renamed'
}

export interface ProcessedDiff {
  content: string
  totalFiles: number
  includedFiles: number
  totalAdditions: number
  totalDeletions: number
  isTruncated: boolean
  omittedFiles: string[]
  estimatedTokens: number
}

export interface ContextFile {
  path: string
  content: string
  tokenEstimate: number
}

export interface ProjectContext {
  files: ContextFile[]
  compiled: string
  totalTokens: number
  truncated: boolean
}

export interface ReviewIssue {
  severity: 'critical' | 'major' | 'minor'
  type: 'correctness' | 'security' | 'performance' | 'project_rule'
  file: string
  line: number | null
  rule: string | null
  title: string
  description: string
}

export interface ReviewResult {
  verdict: 'APPROVE' | 'REQUEST_CHANGES' | 'NEEDS_DISCUSSION'
  score: number
  summary: string
  projectRulesChecked: boolean
  issues: ReviewIssue[]
  positives: string[]
  suggestions: string[]
}

export class NotFoundError extends Error {
  constructor(msg: string) {
    super(msg)
    this.name = 'NotFoundError'
  }
}

export class AuthError extends Error {
  constructor(msg: string) {
    super(msg)
    this.name = 'AuthError'
  }
}

export class RateLimitError extends Error {
  resetTimestamp?: number
  constructor(msg: string, resetTimestamp?: number) {
    super(msg)
    this.name = 'RateLimitError'
    this.resetTimestamp = resetTimestamp
  }
}

export class TimeoutError extends Error {
  constructor(msg: string) {
    super(msg)
    this.name = 'TimeoutError'
  }
}
