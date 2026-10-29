/**
 * The garage record store: where workbooks live, and the only code that
 * writes them.
 *
 * Everything is kept in one application-managed folder (on Windows,
 * %APPDATA%\JARVIS\garage):
 *
 *   state.json                 which workbooks exist and which is open
 *   workbooks/WB-….xlsx        the workbooks themselves
 *   backups/WB-…/…xlsx         a copy taken before every change
 *   journal/WB-….jsonl         what each confirmed operation changed, for reversal
 *   receipts/RCPT-….pdf|jpg    original receipts, named by their content hash
 *
 * An imported workbook is COPIED in. The file the mechanic picked is only ever
 * read; JARVIS never writes to a file outside this folder except when asked
 * to export, and an export never replaces an existing file unless the
 * mechanic said so.
 *
 * Every write follows the same path, one at a time:
 *   preview  - the plan is built against the workbook as it is now, and the
 *              file's hash remembered;
 *   commit   - only with the plan's id, only if the file still has that hash
 *              (otherwise the preview is stale and must be redone), only if
 *              Excel is not holding it open. A backup is taken, the change is
 *              applied, the result re-read and checked cell by cell
 *              (workbook.mjs verifyWrite), then written to a temporary file and
 *              renamed over the original — so the workbook on disk is always
 *              either the old one or the new one, never half of each.
 *
 * Between the check and the rename the commit holds a lock file beside the
 * workbook, so a second JARVIS (the desktop app and a browser build pointed
 * at the same folder) waits its turn, and re-checks Excel and the file's hash
 * once more immediately before the rename. What cannot be excluded is a
 * program that ignores both and saves in the last instant; Excel itself is
 * covered, because a workbook it has open cannot be renamed over on Windows.
 *
 * Nothing here logs a customer's contact details. Log lines carry operation
 * and record ids only.
 */

import { createHash, randomBytes } from 'node:crypto'
import { constants as FS } from 'node:fs'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { SHEETS, RECORD_TYPES, recordLabel } from './schema.mjs'
import { parseAction, WRITE_ACTIONS, ACTION_TITLES } from './actions.mjs'
import { plan as makePlan, search as searchRecords, historyOf, resolveCustomer, GarageError, receiptRef, recordDigest } from './planner.mjs'
import * as W from './workbook.mjs'
import * as v from './validate.mjs'

export { GarageError }

const PLAN_TTL_MS = 15 * 60_000
const STAGE_TTL_MS = 30 * 60_000
const MAX_STAGED = 8
export const MAX_RECEIPT_BYTES = 15 * 1024 * 1024
const KEEP_BACKUPS = 60
/** A lock older than this was left by a process that died mid-commit. */
const LOCK_STALE_MS = 2 * 60_000

const RECEIPT_TYPES = {
  pdf: { ext: '.pdf', magic: (b) => b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 },
  jpeg: { ext: '.jpg', magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  png: { ext: '.png', magic: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  webp: { ext: '.webp', magic: (b) => b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 },
}

/** What a file really is, from its first bytes; its name is not trusted. */
export function sniffReceipt(bytes) {
  for (const [kind, t] of Object.entries(RECEIPT_TYPES)) if (bytes.length > 12 && t.magic(bytes)) return { kind, ext: t.ext }
  return null
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const wbIdOk = (id) => typeof id === 'string' && /^WB-[0-9A-HJKMNP-TV-Z]{10}$/.test(id)

/** A file name for display or export: no path, no control or reserved characters. */
export function safeFileName(name, fallback = 'Garage Records') {
  const base = String(name ?? '').split(/[\\/]/).pop() ?? ''
  const clean = v
    .cleanText(base.replace(/\.(xlsx|xlsm|xls|csv)$/i, ''))
    .replace(/[<>:"|?*]/g, '')
    .replace(/^[.\s=+\-@]+/, '')
    .slice(0, 60)
    .trim()
  return clean || fallback
}

/** Windows reports a file another program holds open as one of these. */
const LOCK_CODES = new Set(['EBUSY', 'EPERM', 'EACCES'])

const lockedError = () =>
  new GarageError(
    'locked',
    'The workbook is open in another program (probably Excel). Close it there and try again. Nothing was changed.',
  )

/**
 * Writes `bytes` to `target` atomically: a temporary file in the same folder,
 * flushed to disk, then renamed over the target.
 */
export async function writeAtomic(target, bytes, { overwrite = true } = {}) {
  const dir = path.dirname(target)
  const tmp = path.join(dir, `.${path.basename(target)}.${randomBytes(6).toString('hex')}.tmp`)
  if (!overwrite) {
    try {
      await fs.access(target, FS.F_OK)
      throw new GarageError('exists', `${path.basename(target)} already exists.`)
    } catch (err) {
      if (err instanceof GarageError) throw err
    }
  }
  const fh = await fs.open(tmp, 'wx')
  try {
    await fh.writeFile(bytes)
    await fh.sync()
  } finally {
    await fh.close()
  }
  try {
    await fs.rename(tmp, target)
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {})
    if (LOCK_CODES.has(err?.code)) throw lockedError()
    throw new GarageError('io', `The workbook could not be saved (${err?.code ?? 'error'}). Nothing was changed.`)
  }
}

/** Excel's "owner file" — ~$Name.xlsx beside a workbook it has open. */
async function openInExcel(file) {
  const owner = path.join(path.dirname(file), `~$${path.basename(file).slice(2)}`)
  const owner2 = path.join(path.dirname(file), `~$${path.basename(file)}`)
  for (const f of [owner, owner2]) {
    try {
      await fs.access(f, FS.F_OK)
      return true
    } catch {
      /* not there */
    }
  }
  // On Windows a workbook open in Excel cannot be opened for writing.
  if (process.platform === 'win32') {
    try {
      const fh = await fs.open(file, 'r+')
      await fh.close()
    } catch (err) {
      if (LOCK_CODES.has(err?.code)) return true
    }
  }
  return false
}

/**
 * @param {{ root: string, now?: () => Date, log?: (level: string, msg: string) => void }} opts
 */
export function createGarageStore({ root, now = () => new Date(), log = () => {} }) {
  const dirs = {
    workbooks: path.join(root, 'workbooks'),
    backups: path.join(root, 'backups'),
    journal: path.join(root, 'journal'),
    receipts: path.join(root, 'receipts'),
  }
  const statePath = path.join(root, 'state.json')
  const plans = new Map()
  const staged = new Map()
  let chain = Promise.resolve()
  let ready = null

  /** One operation at a time, in order; a failure does not stop the queue. */
  const serial = (fn) => {
    const run = chain.then(fn, fn)
    chain = run.catch(() => {})
    return run
  }

  const newId = (prefix) => v.newId(prefix, (n) => randomBytes(n))

  async function init() {
    ready ??= (async () => {
      for (const d of Object.values(dirs)) await fs.mkdir(d, { recursive: true })
    })()
    return ready
  }

  async function readState() {
    await init()
    try {
      const s = JSON.parse(await fs.readFile(statePath, 'utf8'))
      if (s && typeof s === 'object' && s.workbooks && typeof s.workbooks === 'object') return s
    } catch (err) {
      if (err?.code !== 'ENOENT') log('warn', `garage state unreadable (${err?.code ?? err?.name}); starting a new one`)
    }
    return { version: 1, active: null, workbooks: {} }
  }

  async function saveState(s) {
    await writeAtomic(statePath, Buffer.from(JSON.stringify(s, null, 2)))
  }

  const fileOf = (id) => path.join(dirs.workbooks, `${id}.xlsx`)

  async function activeId() {
    const s = await readState()
    if (!s.active || !wbIdOk(s.active) || !s.workbooks[s.active]) {
      throw new GarageError('no_workbook', 'No garage workbook is open. Create a new one or import an existing workbook first.')
    }
    return { id: s.active, meta: s.workbooks[s.active], state: s }
  }

  async function load(id) {
    let bytes
    try {
      bytes = new Uint8Array(await fs.readFile(fileOf(id)))
    } catch (err) {
      if (LOCK_CODES.has(err?.code)) throw lockedError()
      throw new GarageError('io', 'The garage workbook could not be read from disk.')
    }
    const hash = sha256(bytes)
    const model = await W.openWorkbook(bytes)
    const data = {}
    const issues = []
    for (const type of RECORD_TYPES) {
      const t = W.readTable(model, type)
      data[type] = t.records
      for (const i of t.issues) issues.push({ sheet: SHEETS[type].sheet, ...i })
    }
    const writable = !model.blockers.length && !model.problems.length
    return { bytes, hash, model, data, issues, writable }
  }

  const journalPath = (id) => path.join(dirs.journal, `${id}.jsonl`)

  /**
   * The journal, line by line. A line that cannot be read — the tail of an
   * append cut short by a crash or a full disk — is skipped and counted, and
   * costs only the operation it described: every other entry is still there.
   */
  async function readJournal(id) {
    let text
    try {
      text = await fs.readFile(journalPath(id), 'utf8')
    } catch {
      return { entries: [], damaged: 0 }
    }
    const entries = []
    let damaged = 0
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        const e = JSON.parse(line)
        if (e && typeof e.opId === 'string' && Array.isArray(e.changes)) entries.push(e)
        else damaged++
      } catch {
        damaged++
      }
    }
    return { entries, damaged }
  }
  const journalOf = async (id) => (await readJournal(id)).entries

  /** Appends one entry on a line of its own, even after a torn last line. */
  async function appendJournal(id, entry) {
    const file = journalPath(id)
    let lead = ''
    try {
      const fh = await fs.open(file, 'r')
      try {
        const { size } = await fh.stat()
        if (size) {
          const last = Buffer.alloc(1)
          await fh.read(last, 0, 1, size - 1)
          if (last[0] !== 0x0a) lead = '\n'
        }
      } finally {
        await fh.close()
      }
    } catch {
      /* no journal yet */
    }
    await fs.appendFile(file, `${lead}${JSON.stringify(entry)}\n`)
  }

  /**
   * Holds the workbook's lock file for the length of `fn`. One JARVIS
   * process already runs one operation at a time (serial below); this is for
   * two processes sharing the folder.
   */
  async function withLock(id, fn) {
    const lock = path.join(dirs.workbooks, `${id}.lock`)
    let fh
    for (let attempt = 0; !fh; attempt++) {
      try {
        fh = await fs.open(lock, 'wx')
      } catch (err) {
        if (err?.code !== 'EEXIST') throw new GarageError('io', `The workbook could not be locked for saving (${err?.code ?? 'error'}). Nothing was changed.`)
        const age = await fs.stat(lock).then((st) => Date.now() - st.mtimeMs, () => 0)
        if (attempt === 0 && age > LOCK_STALE_MS) {
          log('warn', `garage: clearing a stale lock on ${id}`)
          await fs.rm(lock, { force: true })
          continue
        }
        throw new GarageError('locked', 'Another JARVIS window is saving to this workbook. Try again in a moment. Nothing was changed.')
      }
    }
    try {
      await fh.writeFile(JSON.stringify({ pid: process.pid, at: new Date().toISOString() }))
      return await fn()
    } finally {
      await fh.close().catch(() => {})
      await fs.rm(lock, { force: true }).catch(() => {})
    }
  }

  /** Last look before the rename: still not open in Excel, still the bytes we checked. */
  async function stillAsPreviewed(file, hash) {
    if (await openInExcel(file)) throw lockedError()
    let bytes
    try {
      bytes = await fs.readFile(file)
    } catch (err) {
      if (LOCK_CODES.has(err?.code)) throw lockedError()
      throw new GarageError('io', 'The garage workbook could not be read from disk. Nothing was changed.')
    }
    if (sha256(bytes) !== hash) {
      throw new GarageError('changed', 'The workbook was changed by another program while saving. Nothing was saved; preview the change again.')
    }
  }

  const strip = (r) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== '_row'))

  function summaryOf(meta, w) {
    return {
      id: meta.id,
      name: meta.name,
      createdAt: meta.createdAt,
      importedFrom: meta.importedFrom ?? null,
      writable: w.writable,
      blockers: w.model.blockers,
      problems: w.model.problems,
      warnings: w.model.warnings,
      issues: w.issues.slice(0, 50),
      issueCount: w.issues.length,
      counts: Object.fromEntries(RECORD_TYPES.map((t) => [t, w.data[t].filter((r) => r.status !== 'Voided').length])),
    }
  }

  function prune() {
    const t = now().getTime()
    for (const [k, p] of plans) if (t - p.at > PLAN_TTL_MS) plans.delete(k)
    for (const [k, s] of staged) if (t - s.at > STAGE_TTL_MS) staged.delete(k)
  }

  // Duplicates are judged against the workbook, not the receipts folder: a
  // receipt stored for a write that then failed (Excel had the file open) is
  // not a purchase, and must not block the retry.

  async function backup(id, bytes, opId) {
    const dir = path.join(dirs.backups, id)
    await fs.mkdir(dir, { recursive: true })
    const stamp = now().toISOString().replace(/[:.]/g, '-')
    const name = `${stamp}_${opId}.xlsx`
    await writeAtomic(path.join(dir, name), bytes, { overwrite: false })
    const all = (await fs.readdir(dir)).filter((f) => f.endsWith('.xlsx')).sort()
    // Old backups are moved aside, never deleted: the oldest beyond the
    // limit go to an archive folder the mechanic can clear themselves.
    if (all.length > KEEP_BACKUPS) {
      const archive = path.join(dir, 'older')
      await fs.mkdir(archive, { recursive: true })
      for (const f of all.slice(0, all.length - KEEP_BACKUPS)) await fs.rename(path.join(dir, f), path.join(archive, f)).catch(() => {})
    }
    return name
  }

  /** commit(), under the lock. */
  async function commitLocked(planId, acknowledged) {
    prune()
    const pending = plans.get(planId)
    if (!pending) throw new GarageError('expired', 'That preview has expired or was already used. Ask again to see a fresh one.')
    const p = pending.plan
    if (p.blocked) throw new GarageError('blocked', p.blocked)
    if (p.requiresAck && acknowledged !== true) {
      throw new GarageError('blocked', 'This change needs you to tick the confirmation for the warnings shown.')
    }
    const { id } = await activeId()
    if (id !== pending.workbook) throw new GarageError('changed', 'A different workbook is open now. Preview the change again.')
    const file = fileOf(id)
    if (await openInExcel(file)) throw lockedError()
    const w = await load(id)
    if (w.hash !== pending.hash) {
      plans.delete(planId)
      throw new GarageError('changed', 'The workbook changed after this preview was made. Preview it again so you can see what it will do now.')
    }
    if (!w.writable) throw new GarageError('readonly', 'This workbook is read-only to JARVIS.')

    const opId = newId('OP')
    const stamp = now().toISOString()
    const before = W.fingerprint(w.model.wb)
    const touched = new Set()
    let added = []
    try {
      const lay = W.ensureLayout(w.model)
      lay.touched.forEach((k) => touched.add(k))
      added = lay.added
      for (const ch of p.changes) {
        const r = ch.op === 'insert' ? W.insertRecord(w.model, ch.type, ch.record) : W.updateRecord(w.model, ch.type, ch.row, ch.fields)
        r.touched.forEach((k) => touched.add(k))
      }
      for (const ch of p.changes) {
        const entry = {
          id: newId('ACT'),
          at: stamp,
          opId,
          operation: p.undoes ? `Reverse ${p.undoes}` : p.title,
          recordType: SHEETS[ch.type].sheet.replace(/s$/, ''),
          recordId: ch.id,
          summary: ch.label,
          changes: auditText(ch),
          source: pending.source,
        }
        W.insertRecord(w.model, 'activity', entry).touched.forEach((k) => touched.add(k))
      }
    } catch (err) {
      if (err instanceof W.WorkbookError) throw new GarageError('blocked', `${err.message} Nothing was changed.`)
      throw err
    }
    const bytes = await W.toBytes(w.model.wb)
    try {
      await W.verifyWrite(before, bytes, touched, added)
    } catch (err) {
      log('error', `garage: ${opId} failed verification: ${err.message}`)
      throw new GarageError('blocked', err.message)
    }
    // Each record as it will read back from the saved file, for a reversal
    // to check against later.
    const reread = await W.openWorkbook(bytes)
    const digests = new Map()
    for (const type of new Set(p.changes.map((c) => c.type))) {
      for (const r of W.readTable(reread, type).records) if (p.changes.some((c) => c.id === r.id)) digests.set(r.id, recordDigest(r))
    }

    const backupName = await backup(id, w.bytes, opId)
    for (const ch of p.changes) {
      if (!ch.receipt) continue
      const s = staged.get(ch.receipt)
      if (!s) throw new GarageError('expired', 'The uploaded receipt is no longer available. Upload it again. Nothing was changed.')
      const target = path.join(dirs.receipts, `${receiptRef(s.sha256)}${s.ext}`)
      await writeAtomic(target, s.bytes, { overwrite: false }).catch((err) => {
        if (err?.code !== 'exists') throw err
      })
    }
    await stillAsPreviewed(file, pending.hash)
    await writeAtomic(file, bytes)
    plans.delete(planId)
    for (const ch of p.changes) if (ch.receipt) staged.delete(ch.receipt)

    const journalEntry = {
      opId,
      at: stamp,
      title: p.title,
      action: pending.action.type,
      source: pending.source,
      backup: backupName,
      ...(p.undoes ? { undoes: p.undoes } : {}),
      ...(p.structuredItems?.length ? { items: p.structuredItems } : {}),
      changes: p.changes.map((ch) => ({
        op: ch.op,
        type: ch.type,
        id: ch.id,
        label: ch.label,
        before: ch.op === 'insert' ? null : ch.before,
        after: ch.op === 'insert' ? { version: 1 } : ch.fields,
        digest: digests.get(ch.id) ?? null,
      })),
    }
    // The workbook is saved from here on, so nothing below may report the
    // operation as failed. A journal that cannot be written only costs
    // the ability to reverse this one operation, and the result says so.
    let reversible = true
    try {
      await appendJournal(id, journalEntry)
    } catch (err) {
      reversible = false
      log('warn', `garage: ${opId} saved but its journal entry was not (${err?.code ?? 'error'})`)
    }
    log('info', `garage: ${opId} ${pending.action.type} committed (${p.changes.map((c) => c.id).join(', ')})`)
    return {
      ok: true,
      opId,
      title: p.title,
      summary: p.summary ?? null,
      changes: p.changes.map((c) => ({ op: c.op, type: c.type, id: c.id, label: c.label })),
      focus: p.focus ?? null,
      backup: backupName,
      reversible,
    }
  }

  /* --------------------------------------------------------------- API */

  const api = {
    root,

    async status() {
      const s = await readState()
      const workbooks = Object.values(s.workbooks).map((m) => ({ id: m.id, name: m.name, createdAt: m.createdAt, importedFrom: m.importedFrom ?? null }))
      if (!s.active || !s.workbooks[s.active]) return { active: null, workbooks }
      try {
        const w = await load(s.active)
        return { active: summaryOf(s.workbooks[s.active], w), workbooks }
      } catch (err) {
        return { active: null, workbooks, error: err.message }
      }
    },

    createWorkbook({ name } = {}) {
      return serial(async () => {
        const s = await readState()
        const id = newId('WB')
        const title = safeFileName(name)
        await writeAtomic(fileOf(id), await W.createTemplate(title), { overwrite: false })
        s.workbooks[id] = { id, name: title, createdAt: now().toISOString() }
        s.active = id
        await saveState(s)
        log('info', `garage: created workbook ${id}`)
        return api.status()
      })
    },

    /**
     * Copies a workbook into managed storage after checking it is one JARVIS
     * can read. The bytes passed in are never written back anywhere.
     */
    importWorkbook({ name, bytes }) {
      return serial(async () => {
        const data = toBytes(bytes)
        let model
        try {
          model = await W.openWorkbook(data)
        } catch (err) {
          throw new GarageError('unsupported', err.message)
        }
        if (model.problems.length) {
          throw new GarageError(
            'unsupported',
            `This workbook is not in the garage records format: ${model.problems.join(' ')} Nothing was imported.`,
          )
        }
        const s = await readState()
        const id = newId('WB')
        await writeAtomic(fileOf(id), data, { overwrite: false })
        s.workbooks[id] = {
          id,
          name: safeFileName(name),
          createdAt: now().toISOString(),
          importedFrom: safeFileName(name, 'workbook') + '.xlsx',
        }
        s.active = id
        await saveState(s)
        log('info', `garage: imported workbook ${id}${model.blockers.length ? ' (read-only)' : ''}`)
        return api.status()
      })
    },

    async selectWorkbook({ id }) {
      return serial(async () => {
        const s = await readState()
        if (!wbIdOk(id) || !s.workbooks[id]) throw new GarageError('not_found', 'That workbook is not in garage records.')
        s.active = id
        await saveState(s)
        return api.status()
      })
    },

    /** The open workbook's bytes and a file name to save them under. */
    async exportWorkbook() {
      const { id, meta } = await activeId()
      const w = await load(id)
      return { bytes: w.bytes, filename: `${meta.name} ${now().toISOString().slice(0, 10)}.xlsx` }
    },

    /** Saves a copy at `dest`. Only replaces an existing file when `overwrite` is set. */
    async exportTo({ dest, overwrite = false }) {
      if (typeof dest !== 'string' || !path.isAbsolute(dest) || !/\.xlsx$/i.test(dest)) {
        throw new GarageError('invalid', 'Export needs a full path ending in .xlsx.')
      }
      const { bytes } = await api.exportWorkbook()
      if (overwrite && (await openInExcel(dest))) throw lockedError()
      await writeAtomic(dest, bytes, { overwrite })
      log('info', 'garage: exported workbook')
      return { ok: true, path: dest }
    },

    async records() {
      const { id, meta } = await activeId()
      const w = await load(id)
      const { entries: journal, damaged } = await readJournal(id)
      const undone = new Set(journal.filter((e) => e.undoes).map((e) => e.undoes))
      return {
        workbook: summaryOf(meta, w),
        customers: w.data.customer.map(strip),
        vehicles: w.data.vehicle.map(strip),
        purchases: w.data.purchase.map(strip),
        activity: w.data.activity.map(strip).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 500),
        journalDamaged: damaged,
        operations: journal
          .slice(-100)
          .reverse()
          .map((e) => ({ opId: e.opId, at: e.at, title: e.title, undoes: e.undoes ?? null, undone: undone.has(e.opId), labels: e.changes.map((c) => c.label) })),
      }
    },

    async search({ text }) {
      const { id } = await activeId()
      const w = await load(id)
      return { results: searchRecords(w.data, String(text ?? '').slice(0, 120)) }
    },

    async history({ customerId }) {
      const { id } = await activeId()
      const w = await load(id)
      const c = resolveCustomer({ id: v.recordId('customer', customerId, 'CUS') }, w.data)
      const h = historyOf(w.data, c)
      return { ...h, customer: strip(h.customer), vehicles: h.vehicles.map(strip), purchases: h.purchases.map(strip), activity: h.activity.map(strip) }
    },

    /**
     * Holds an uploaded receipt in memory until a purchase using it is
     * confirmed or the upload expires. Returns its id and whether this exact
     * file has been added before.
     */
    async stageReceipt({ name, bytes }) {
      prune()
      const data = toBytes(bytes)
      if (!data.length) throw new GarageError('invalid', 'The receipt file is empty.')
      if (data.length > MAX_RECEIPT_BYTES) throw new GarageError('invalid', 'The receipt is larger than 15 MB.')
      const kind = sniffReceipt(data)
      if (!kind) throw new GarageError('unsupported', 'Receipts must be a PDF, JPEG, PNG or WebP file.')
      if (staged.size >= MAX_STAGED) staged.delete(staged.keys().next().value)
      const sha = sha256(data)
      const uploadId = `UP-${randomBytes(8).toString('hex')}`
      staged.set(uploadId, { bytes: data, sha256: sha, ext: kind.ext, kind: kind.kind, name: safeFileName(String(name ?? '').replace(/\.(pdf|jpe?g|png|webp)$/i, ''), 'receipt') + kind.ext, at: now().getTime() })
      let duplicateOf = null
      try {
        const { id } = await activeId()
        const w = await load(id)
        const ref = receiptRef(sha)
        const hit = w.data.purchase.find((p) => p.status !== 'Voided' && p.receiptRef?.startsWith(ref))
        if (hit) duplicateOf = { id: hit.id, label: recordLabel('purchase', hit) }
      } catch {
        /* no workbook yet: nothing to be a duplicate of */
      }
      return { uploadId, sha256: sha, kind: kind.kind, duplicateOf }
    },

    /** A stored receipt's bytes, by the reference in its purchase row. */
    async receipt({ ref }) {
      const m = /^(RCPT-[0-9a-f]{24})(\.(pdf|jpg|png|webp))$/.exec(String(ref ?? ''))
      if (!m) throw new GarageError('invalid', 'That is not a receipt reference.')
      try {
        return { bytes: new Uint8Array(await fs.readFile(path.join(dirs.receipts, `${m[1]}${m[2]}`))), ext: m[2] }
      } catch {
        throw new GarageError('not_found', 'That receipt file is not in storage.')
      }
    },

    /**
     * Builds the plan for an action. Reads return their results directly;
     * writes return a plan to show, with an id to confirm it by.
     */
    async preview(input, { source = 'chat' } = {}) {
      prune()
      const parsed = parseAction(input)
      if (!parsed.ok) throw new GarageError('invalid', parsed.error)
      const action = parsed.action
      const { id } = await activeId()
      const w = await load(id)
      const journal = action.type === 'undo' ? await journalOf(id) : []
      const p = makePlan(action, w.data, {
        now: now(),
        newId,
        journal,
        staged: (uid) => staged.get(uid) ?? null,
      })
      if (p.kind === 'read') return strip({ ...p, results: p.results, purchases: p.purchases?.map(strip), history: p.history && serialHistory(p.history) })
      if (!w.writable) {
        p.blocked = `This workbook is read-only to JARVIS because it contains ${[...w.model.blockers, ...w.model.problems].join(', ')}. Nothing will be changed.`
      }
      const planId = `PL-${randomBytes(8).toString('hex')}`
      plans.set(planId, { plan: p, action, source, workbook: id, hash: w.hash, at: now().getTime() })
      return { planId, ...publicPlan(p), expiresInMs: PLAN_TTL_MS }
    },

    cancel({ planId }) {
      plans.delete(planId)
      return { ok: true }
    },

    /** Applies a previewed plan. The only route by which a workbook changes. */
    commit({ planId, acknowledged = false }) {
      return serial(() => {
        const pending = plans.get(planId)
        return pending ? withLock(pending.workbook, () => commitLocked(planId, acknowledged)) : commitLocked(planId, acknowledged)
      })
    },

    async backups() {
      const { id } = await activeId()
      try {
        const files = (await fs.readdir(path.join(dirs.backups, id))).filter((f) => f.endsWith('.xlsx')).sort().reverse()
        return { backups: files.map((f) => ({ name: f, opId: /_(OP-[0-9A-Z]{10})\.xlsx$/.exec(f)?.[1] ?? null })) }
      } catch {
        return { backups: [] }
      }
    },

    /**
     * Puts a backup back as the workbook. The current workbook is backed up
     * first, so a restore can itself be undone by restoring that.
     */
    restoreBackup({ name, confirm }) {
      return serial(async () => {
        if (confirm !== true) throw new GarageError('blocked', 'Restoring a backup needs explicit confirmation.')
        const { id } = await activeId()
        return withLock(id, () => restoreLocked(id, name))
      })
    },
  }

  async function restoreLocked(id, name) {
    if (!/^[0-9TZ-]+_OP-[0-9A-HJKMNP-TV-Z]{10}\.xlsx$/.test(String(name))) throw new GarageError('invalid', 'That is not a backup of this workbook.')
    const src = path.join(dirs.backups, id, name)
    let bytes
    try {
      bytes = new Uint8Array(await fs.readFile(src))
    } catch {
      throw new GarageError('not_found', 'That backup is not there.')
    }
    await W.openWorkbook(bytes)
    const file = fileOf(id)
    if (await openInExcel(file)) throw lockedError()
    const current = new Uint8Array(await fs.readFile(file))
    const opId = newId('OP')
    const saved = await backup(id, current, opId)
    await stillAsPreviewed(file, sha256(current))
    await writeAtomic(file, bytes)
    // Restored from here on: every preview was made against the old
    // contents, and a journal that cannot be written does not undo that.
    plans.clear()
    let journaled = true
    try {
      await appendJournal(id, { opId, at: now().toISOString(), title: 'Restore backup', action: 'restore', restored: name, backup: saved, changes: [] })
    } catch (err) {
      journaled = false
      log('warn', `garage: ${opId} restored but its journal entry was not (${err?.code ?? 'error'})`)
    }
    log('info', `garage: ${opId} restored a backup`)
    return { ok: true, opId, backup: saved, journaled }
  }
  return api
}

function toBytes(bytes) {
  if (bytes instanceof Uint8Array) return bytes
  if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes)
  if (typeof bytes === 'string') return new Uint8Array(Buffer.from(bytes, 'base64'))
  throw new GarageError('invalid', 'No file was received.')
}

function serialHistory(h) {
  const s = (r) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== '_row'))
  return { ...h, customer: s(h.customer), vehicles: h.vehicles.map(s), purchases: h.purchases.map(s), activity: h.activity.map(s) }
}

/** The plan as the interface sees it: no row numbers or internal fields. */
function publicPlan(p) {
  return {
    kind: p.kind,
    title: p.title,
    warnings: p.warnings,
    duplicates: p.duplicates,
    blocked: p.blocked,
    requiresAck: p.requiresAck,
    undoes: p.undoes ?? null,
    focus: p.focus ?? null,
    changes: p.changes.map((c) => ({ op: c.op, type: c.type, id: c.id, label: c.label, rows: c.rows })),
  }
}

/** One line for the Activity Log: what changed, with contact details masked. */
function auditText(ch) {
  const contact = new Set(SHEETS[ch.type].columns.filter((c) => c.contact).map((c) => c.key))
  if (ch.op === 'insert') {
    return `Added: ${ch.rows.map((r) => (contact.has(r.field) ? r.label : `${r.label} ${r.after}`)).join('; ')}`.slice(0, 1000)
  }
  return ch.rows
    .map((r) => (contact.has(r.field) ? `${r.label}: changed` : `${r.label}: ${r.before || '(blank)'} → ${r.after || '(blank)'}`))
    .join('; ')
    .slice(0, 1000)
}

export { ACTION_TITLES, WRITE_ACTIONS }
