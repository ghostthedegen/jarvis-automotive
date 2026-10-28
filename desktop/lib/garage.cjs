'use strict'
/**
 * Garage records in the desktop app: the workbooks live on the Windows side,
 * under %APPDATA%\JARVIS\garage, and the page reaches them through three IPC
 * channels and nothing else.
 *
 *   jarvis:garage         { op, args } -> the record host (garage/host.mjs),
 *                         which validates both again
 *   jarvis:garage-export  a native Save dialog, then a copy written there. The
 *                         page never names a path; Windows' own "replace?"
 *                         prompt is the permission to overwrite.
 *   jarvis:garage-open-receipt
 *                         opens a stored receipt in its default viewer, by the
 *                         reference in its purchase row only
 *
 * The packaged app carries no node_modules, so the host is bundled into
 * garage-host.cjs at package time (desktop/scripts/bundle-garage.mjs). An
 * unpackaged run loads the source directly.
 */

const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const RECEIPT_REF = /^RCPT-[0-9a-f]{24}\.(pdf|jpg|png|webp)$/

function registerGarage({ app, ipcMain, dialog, shell, isTrusted, getWindow, log }) {
  const root = path.join(app.getPath('userData'), 'garage')
  let hostPromise = null
  const host = () => {
    hostPromise ??= (async () => {
      const bundled = path.join(__dirname, 'garage-host.cjs')
      const mod = app.isPackaged || !fs.existsSync(path.join(__dirname, '..', '..', 'garage', 'host.mjs'))
        ? require(bundled)
        : await import(pathToFileURL(path.join(__dirname, '..', '..', 'garage', 'host.mjs')).href)
      return mod.createGarageHost({ root, log: (level, msg) => (log[level] ?? log.info)(msg) })
    })().catch((err) => {
      hostPromise = null
      throw err
    })
    return hostPromise
  }
  const refused = { ok: false, error: { code: 'invalid', message: 'Refused.' } }
  const failed = (err) => {
    log.error(`garage host unavailable (${err?.code ?? err?.name ?? 'error'})`)
    return { ok: false, error: { code: 'io', message: 'Garage records could not start. Nothing was changed.' } }
  }

  ipcMain.handle('jarvis:garage', async (event, op, args) => {
    if (!isTrusted(event.senderFrame?.url ?? '')) return refused
    if (typeof op !== 'string' || op.length > 40) return refused
    try {
      return await (await host()).call(op, args && typeof args === 'object' ? args : {})
    } catch (err) {
      return failed(err)
    }
  })

  ipcMain.handle('jarvis:garage-export', async (event) => {
    if (!isTrusted(event.senderFrame?.url ?? '')) return refused
    let h
    try {
      h = await host()
    } catch (err) {
      return failed(err)
    }
    try {
      const { filename } = await h.store.exportWorkbook()
      const win = getWindow()
      const pick = await dialog.showSaveDialog(win ?? undefined, {
        title: 'Export garage workbook',
        defaultPath: path.join(app.getPath('documents'), filename),
        filters: [{ name: 'Excel workbook', extensions: ['xlsx'] }],
        properties: ['showOverwriteConfirmation', 'createDirectory'],
      })
      if (pick.canceled || !pick.filePath) return { ok: true, result: { canceled: true } }
      const dest = /\.xlsx$/i.test(pick.filePath) ? pick.filePath : `${pick.filePath}.xlsx`
      // Only a file the mechanic chose, and was asked about replacing, in the
      // dialog just shown. A name the dialog did not see (".xlsx" appended)
      // is never overwritten.
      const overwrite = dest === pick.filePath && fs.existsSync(dest)
      const done = await h.store.exportTo({ dest, overwrite })
      return { ok: true, result: { path: done.path, name: path.basename(done.path) } }
    } catch (err) {
      if (err?.name === 'GarageError') return { ok: false, error: { code: err.code, message: err.message } }
      return failed(err)
    }
  })

  ipcMain.handle('jarvis:garage-open-receipt', async (event, ref) => {
    if (!isTrusted(event.senderFrame?.url ?? '')) return false
    if (typeof ref !== 'string' || !RECEIPT_REF.test(ref)) return false
    const file = path.join(root, 'receipts', ref)
    if (!fs.existsSync(file)) return false
    return (await shell.openPath(file)) === ''
  })

  // For the self-test (lib/selftest.cjs), which checks the workbook in Excel.
  return { host, root }
}

module.exports = { registerGarage }
