'use strict'
/**
 * Plain-text log files, one per source, in the app's logs directory
 * (%APPDATA%\JARVIS\logs on Windows). A desktop app has no terminal to scroll
 * back through, so when a mechanic says "it stopped listening", these files
 * are the only record of why.
 *
 * Each file is rotated once at 5 MB to `<name>.old.log`, so a long-running
 * workshop machine never fills its disk with logs.
 */

const fs = require('node:fs')
const path = require('node:path')

const MAX_BYTES = 5 * 1024 * 1024

function createLog(dir, name, { mirror = true } = {}) {
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${name}.log`)
  let size = 0
  try {
    size = fs.statSync(file).size
  } catch {
    /* new file */
  }

  const rotate = () => {
    try {
      fs.renameSync(file, path.join(dir, `${name}.old.log`))
    } catch {
      /* nothing to rotate */
    }
    size = 0
  }
  if (size > MAX_BYTES) rotate()

  const write = (level, parts) => {
    const text = parts
      .map((p) => (p instanceof Error ? p.stack || p.message : typeof p === 'string' ? p : JSON.stringify(p)))
      .join(' ')
    const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} ${text}\n`
    if (mirror) (level === 'error' ? process.stderr : process.stdout).write(`[${name}] ${line}`)
    try {
      if (size + line.length > MAX_BYTES) rotate()
      fs.appendFileSync(file, line)
      size += line.length
    } catch {
      /* a full or read-only disk must never take the app down */
    }
  }

  return {
    file,
    info: (...p) => write('info', p),
    warn: (...p) => write('warn', p),
    error: (...p) => write('error', p),
    /** Raw output from a child process, already line-oriented. */
    raw: (level, chunk) => {
      for (const l of String(chunk).split(/\r?\n/)) if (l.trim()) write(level, [l])
    },
  }
}

module.exports = { createLog }
