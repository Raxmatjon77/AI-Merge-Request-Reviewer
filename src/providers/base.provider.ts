import type { DetectedProvider, PRDetails, ChangedFile } from '../types/index.js'

export abstract class BaseGitProvider {
  abstract fetchDetails(p: DetectedProvider): Promise<PRDetails>
  abstract fetchDiff(p: DetectedProvider): Promise<string>
  abstract fetchChangedFiles(p: DetectedProvider): Promise<ChangedFile[]>
  // Returns null if file does not exist (404). Throws on all other errors.
  abstract fetchFileContent(
    p: DetectedProvider,
    filePath: string,
    ref: string,
  ): Promise<string | null>
}
