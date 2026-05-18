type Level = 'info' | 'warn' | 'error' | 'debug'

function log(level: Level, message: string, meta?: object): void {
  const timestamp = new Date().toISOString()
  const metaStr = meta ? ' ' + JSON.stringify(meta) : ''
  const output = `[${timestamp}] [${level.toUpperCase()}] ${message}${metaStr}`

  if (level === 'error') {
    console.error(output)
  } else if (level === 'warn') {
    console.warn(output)
  } else {
    console.log(output)
  }
}

export const logger = {
  info: (msg: string, meta?: object) => log('info', msg, meta),
  warn: (msg: string, meta?: object) => log('warn', msg, meta),
  error: (msg: string, meta?: object) => log('error', msg, meta),
  debug: (msg: string, meta?: object) => log('debug', msg, meta),
}
