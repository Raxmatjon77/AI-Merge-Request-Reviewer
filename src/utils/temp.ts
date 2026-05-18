import { tmpdir } from 'os'
import { join } from 'path'
import { writeFile, unlink, access } from 'fs/promises'
import { randomUUID } from 'crypto'
import { logger } from './logger.js'

export async function writeTempFile(content: string, suffix = '.md'): Promise<string> {
  const filePath = join(tmpdir(), `pr-review-${randomUUID()}${suffix}`)
  await writeFile(filePath, content, 'utf-8')
  return filePath
}

export async function removeTempFile(filePath: string): Promise<void> {
  try {
    await access(filePath)
    await unlink(filePath)
  } catch {
    logger.debug('Temp file already removed or not found', { filePath })
  }
}
