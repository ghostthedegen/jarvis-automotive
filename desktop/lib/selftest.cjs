'use strict'
/**
 * `JARVIS.exe --self-test=<report.json> [--self-test-audio=<dir>]`
 *
 * Opens the real window, runs the checks below inside the real page, writes a
 * JSON report and quits. It exists because the questions that matter for the
 * desktop app — does the microphone open, does Chrome's speech recognition
 * work here (it does not), does on-device Whisper load and transcribe, can the
 * page reach the bridge, is Node really out of reach — can only be answered
 * inside Electron on Windows, not in a unit test.
 *
 * <dir> may hold jarvis_t0.wav ... jarvis_t9.wav (16-bit PCM); each is run
 * through the local transcriber exactly as a recorded segment would be.
 * --self-test-stt-device=webgpu|wasm forces the inference backend.
 * --self-test-stt-model=<model> transcribes the clips with another on-device
 *   model (one of config.ts's LOCAL_STT_MODEL choices), to compare them.
 */

const fs = require('node:fs')
const path = require('node:path')

/** Runs in the page. Must be self-contained: it is serialised as a string. */
async function inPage(clips, bridgeUrl, sttDevice, askText, sttModel) {
  const r = {}
  const step = async (name, fn, ms = 20000) => {
    const t0 = performance.now()
    try {
      r[name] = await Promise.race([
        fn(),
        new Promise((_, no) => setTimeout(() => no(new Error(`timed out after ${ms}ms`)), ms)),
      ])
    } catch (err) {
      r[name] = { error: String(err && err.message ? err.message : err) }
    }
    if (r[name] && typeof r[name] === 'object') r[name].ms = Math.round(performance.now() - t0)
  }

  await step('isolation', async () => ({
    desktopApi: typeof window.jarvisDesktop === 'object' && Object.keys(window.jarvisDesktop),
    require: typeof window.require,
    process: typeof window.process,
    origin: location.origin,
    secureContext: window.isSecureContext,
    crossOriginIsolated: window.crossOriginIsolated,
  }))

  await step('microphone', async () => {
    const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput')
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    const track = stream.getAudioTracks()[0]
    const ctx = new AudioContext()
    const an = ctx.createAnalyser()
    ctx.createMediaStreamSource(stream).connect(an)
    const buf = new Float32Array(an.fftSize)
    let peak = 0
    const until = performance.now() + 1500
    while (performance.now() < until) {
      await new Promise((ok) => setTimeout(ok, 50))
      an.getFloatTimeDomainData(buf)
      for (const v of buf) peak = Math.max(peak, Math.abs(v))
    }
    const rec = typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
    stream.getTracks().forEach((t) => t.stop())
    await ctx.close()
    return { inputs: devices.length, label: track && track.label, peak: Number(peak.toFixed(4)), opusRecorder: rec }
  })

  await step('webSpeechRecognition', async () => {
    const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!Ctor) return { exists: false }
    return await new Promise((ok) => {
      const rec = new Ctor()
      rec.continuous = true
      const done = (outcome) => {
        try {
          rec.abort()
        } catch {}
        ok({ exists: true, outcome })
      }
      rec.onerror = (e) => done(`error: ${e.error}`)
      rec.onresult = () => done('result')
      rec.onend = () => done('ended without result')
      try {
        rec.start()
      } catch (err) {
        done(`threw: ${err.message}`)
      }
      setTimeout(() => done('no event within 8s'), 8000)
    })
  }, 12000)

  await step('speechSynthesis', async () => {
    let voices = speechSynthesis.getVoices()
    if (!voices.length) {
      await new Promise((ok) => {
        speechSynthesis.addEventListener('voiceschanged', ok, { once: true })
        setTimeout(ok, 3000)
      })
      voices = speechSynthesis.getVoices()
    }
    return { voices: voices.length, british: voices.filter((v) => /en-GB/i.test(v.lang)).map((v) => v.name) }
  })

  await step('webgpu', async () => {
    if (!navigator.gpu) return { available: false }
    const a = await navigator.gpu.requestAdapter()
    return { available: Boolean(a) }
  })

  await step('bridgeHttp', async () => {
    const res = await fetch(`${bridgeUrl}/health`)
    return { status: res.status, body: await res.json() }
  }, 8000)

  // The agent socket wants this launch's key (bridge/server.mjs, CLIENT_KEY):
  // with it the interface gets in, without it nobody does.
  const key = (window.jarvisDesktop && window.jarvisDesktop.bridgeKey && (await window.jarvisDesktop.bridgeKey())) || ''
  const wsUrl = bridgeUrl.replace(/^http/, 'ws')
  const dial = (withKey) =>
    new Promise((ok) => {
      const ws = withKey && key ? new WebSocket(wsUrl, ['jarvis.v1', `jarvis-key.${key}`]) : new WebSocket(wsUrl)
      ws.onopen = () => ok({ open: true, ws })
      ws.onerror = () => ok({ open: false })
    })
  await step('bridgeSocket', async () => {
    const withKey = await dial(true)
    if (withKey.ws) withKey.ws.close()
    const without = await dial(false)
    if (without.ws) without.ws.close()
    return { keyGiven: Boolean(key), open: withKey.open, openWithoutKey: without.open }
  }, 8000)

  // PDF and CSV diagnostics, imported the way the mechanic does it: a file on
  // the Scan Workspace's own file input. Nothing here needs the AI. Each import
  // must become a saved case (src/lib/scan/cases.ts, CASES_KEY); what was
  // already saved at the start is a previous run's, read back from disk.
  await step('scanImport', async () => {
    const KEY = 'jarvis.cases.v1'
    const saved = () => {
      try {
        const v = JSON.parse(localStorage.getItem(KEY) || '[]')
        return Array.isArray(v) ? v : []
      } catch {
        return []
      }
    }
    const input = document.querySelector('input[type="file"][accept^=".pdf,.csv"]')
    if (!input) return { error: 'Scan Workspace file input not found' }
    const atStart = saved().length
    const imports = []
    for (const [file, type] of [
      ['xtool-ip919-sample-report.pdf', 'application/pdf'],
      ['xtool-ip919-sample-livedata.csv', 'text/csv'],
      ['ford-focus-livedata-test.csv', 'text/csv'],
    ]) {
      const bytes = await (await fetch(`/samples/${file}`)).arrayBuffer()
      const before = saved().length
      const dt = new DataTransfer()
      dt.items.add(new File([bytes], file, { type }))
      input.files = dt.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
      let cases = saved()
      for (let i = 0; i < 60 && cases.length === before; i++) {
        await new Promise((r) => setTimeout(r, 250))
        cases = saved()
      }
      const added = cases.length > before ? cases[cases.length - 1] : null
      imports.push({
        file,
        saved: Boolean(added),
        kind: added ? added.report.kind : null,
        codes: added ? added.report.dtcs.length : null,
        measurements: added ? added.report.measurements.length : null,
        recordings: added && added.report.recordings ? added.report.recordings.length : 0,
      })
    }
    return { atStart, imports, ok: imports.every((x) => x.saved) }
  }, 30000)

  // One real question through the backend, when the run asks for it
  // (--self-test-ask): what the AI said, or the sentence the mechanic would hear.
  if (askText) {
    await step('aiAsk', async () => {
      const { ws } = await dial(true)
      if (!ws) return { error: 'socket would not open' }
      const t0 = performance.now()
      const frames = []
      const end = await new Promise((ok) => {
        ws.onmessage = (e) => {
          const f = JSON.parse(e.data)
          frames.push(f.type)
          if ((f.type === 'done' || f.type === 'error') && f.ask === 'selftest-ask') ok(f)
        }
        ws.send(JSON.stringify({ type: 'ask', id: 'selftest-ask', text: askText, mode: 'fast' }))
      })
      ws.close()
      return {
        ms: Math.round(performance.now() - t0),
        outcome: end.type,
        text: end.type === 'done' ? end.text : null,
        error: end.type === 'error' ? end.message : null,
        code: end.code || null,
        frames: [...new Set(frames)],
      }
    }, 120000)
  }

  await step('localStt', async () => {
    const stt = window.__jarvisStt
    if (!stt) return { error: 'window.__jarvisStt missing' }
    stt.warm(sttDevice || undefined, sttModel || undefined)
    const out = []
    for (const c of clips) {
      const bytes = Uint8Array.from(atob(c.b64), (ch) => ch.charCodeAt(0))
      const t0 = performance.now()
      const text = await stt.transcribe(new Blob([bytes], { type: 'audio/wav' }))
      out.push({ clip: c.name, text, ms: Math.round(performance.now() - t0), inferMs: stt.state.lastMs })
    }
    return { ...JSON.parse(JSON.stringify(stt.state)), clips: out }
  }, 300000)

  return r
}

/**
 * Garage records end to end, in the page, through the real IPC host on the
 * self-test's throwaway profile. Self-contained: serialised as a string.
 * Returns the workbook id for the Excel checks that follow in the main process.
 */
async function garageInPage(heard) {
  const api = window.jarvisDesktop && window.jarvisDesktop.garage
  const hooks = window.__jarvisGarage
  if (!api || !hooks) return { error: 'garage API or page hooks missing' }
  const r = { steps: [] }
  const call = async (op, args) => {
    const out = await api.call(op, args || {})
    if (!out || !out.ok) throw new Error(`${op}: ${out && out.error ? `${out.error.code} ${out.error.message}` : 'no answer'}`)
    return out.result
  }
  const tryCall = (op, args) => api.call(op, args || {})
  const save = async (action, ack) => {
    const plan = await call('preview', { action, source: 'chat' })
    if (plan.blocked) throw new Error(`blocked: ${plan.blocked}`)
    return call('commit', { planId: plan.planId, acknowledged: Boolean(ack) })
  }
  const step = (name, ok, detail) => r.steps.push({ name, ok: Boolean(ok), ...(detail ? { detail } : {}) })
  const fromSaid = (said) => {
    const m = hooks.match(said)
    if (!m || m.kind !== 'action') throw new Error(`not understood: ${said}`)
    return m.action
  }

  // Restart: this profile outlives the process, so the workbook the previous
  // self-test left open is read back here by a new process, from disk.
  const prior = await call('status')
  if (prior.active) {
    const old = await call('records')
    const car = old.vehicles.find((x) => x.registration === 'GK53 UJL' && x.status !== 'Voided')
    const owner = car && old.customers.find((c) => c.id === car.customerId)
    r.restart = { previousWorkbook: prior.active.id, combinedRecordsReloaded: Boolean(owner && owner.name === 'James Wilson' && owner.phone === '07700 900123') }
  } else r.restart = { previousWorkbook: null }

  const st = await call('createWorkbook', { name: 'Self-test Garage' })
  r.workbookId = st.active.id
  step('1 create workbook', st.active.writable && st.active.counts.customer === 0)

  const cus = await save({ ...fromSaid('Add a new customer called James Wilson with phone 07700 900123') })
  const cusId = cus.changes[0].id
  step('2 add customer by text command', /^CUS-/.test(cusId))

  const veh = await save(fromSaid("Add a 2018 Ford Focus registration AB18 XYZ to James Wilson's vehicles"))
  const vehId = veh.changes[0].id
  const mile = fromSaid("Update this vehicle's mileage to 87,000")
  mile.vehicle = { id: vehId }
  await save(mile)
  const recs = await call('records')
  const v = recs.vehicles.find((x) => x.id === vehId)
  step('3 add vehicle linked to customer', v && v.customerId === cusId && v.make === 'Ford' && v.year === 2018)
  step('4 update mileage', v && v.mileage === 87000, v && v.mileage)
  step('leading zero kept', recs.customers[0].phone === '07700 900123', recs.customers[0].phone)

  const dup = await call('preview', { action: { type: 'add_customer', customer: { name: 'Jim Wilson', phone: '+44 7700 900123' } } })
  step('6 duplicate customer blocked', Boolean(dup.blocked))
  await save({ type: 'add_customer', customer: { name: 'James Wilson', phone: '07700 900999' } }, true)
  const amb = await tryCall('preview', { action: { type: 'show_history', customer: { name: 'James Wilson' } } })
  step('7 ambiguous customer rejected', !amb.ok && amb.error.code === 'ambiguous' && amb.error.details.candidates.length === 2)

  // A text PDF receipt, built here so the test needs no files.
  const lines = [
    'EURO MOTOR FACTORS LTD',
    'VAT Reg No: GB 123 4567 89',
    'Invoice No: INV-20931',
    'Date: 12/03/2025',
    'Vehicle Reg: AB18 XYZ',
    '2 x Brake pads front 24.99 49.98',
    'Oil filter 1 8.50 8.50',
    'Subtotal 58.48',
    'VAT 11.70',
    'Total 70.18',
  ]
  const esc = (t) => t.replace(/[\\()]/g, (c) => `\\${c}`)
  const content = `BT /F1 12 Tf 60 780 Td 18 TL\n${lines.map((l) => `(${esc(l)}) '`).join('\n')}\nET`
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let pdf = '%PDF-1.4\n'
  const offs = []
  objs.forEach((o, i) => {
    offs.push(pdf.length)
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`
  })
  const xref = pdf.length
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  const pdfBytes = new TextEncoder().encode(pdf)

  const read = await hooks.extract(new Blob([pdfBytes]))
  const x = read.extraction
  step('5a PDF text extraction', x.source === 'pdf-text' && x.total && x.total.value === 7018 && x.receiptNumber && x.receiptNumber.value === 'INV-20931', {
    total: x.total, date: x.purchaseDate, reg: x.registration, items: x.items.length, missing: x.missing,
  })

  const staged = await call('stageReceipt', { name: 'receipt.pdf', bytes: pdfBytes })
  const purchase = {
    type: 'add_purchase',
    customer: { id: cusId },
    vehicle: { registration: x.registration ? x.registration.value : 'AB18XYZ' },
    purchase: {
      merchant: x.merchant && x.merchant.value,
      receiptNumber: x.receiptNumber && x.receiptNumber.value,
      purchaseDate: x.purchaseDate && x.purchaseDate.value,
      items: x.items.map((i) => ({ description: i.description, quantity: i.quantity, lineTotal: (i.lineTotal / 100).toFixed(2) })),
      subtotal: '58.48',
      vat: '11.70',
      total: (x.total.value / 100).toFixed(2),
    },
    receipt: { uploadId: staged.uploadId },
  }
  await save(purchase)
  const again = await call('stageReceipt', { name: 'receipt-copy.pdf', bytes: pdfBytes })
  const dupPlan = await call('preview', { action: { ...purchase, receipt: { uploadId: again.uploadId } } })
  step('5b receipt stored and linked', (await call('records')).purchases.some((p) => p.receiptRef && p.source === 'receipt'))
  step('6 duplicate receipt detected', Boolean(again.duplicateOf) && Boolean(dupPlan.blocked))

  // OCR: a receipt drawn as a picture, read by Tesseract inside the app.
  const c = document.createElement('canvas')
  c.width = 1100
  c.height = 700
  const g = c.getContext('2d')
  g.fillStyle = '#fff'
  g.fillRect(0, 0, c.width, c.height)
  g.fillStyle = '#000'
  g.font = '34px Arial'
  ;['QUICK PARTS DEPOT', 'Receipt No: R-55821', 'Date: 03/04/2025', 'Wiper blades 18.00', 'Subtotal 15.00', 'VAT 3.00', 'Total 18.00'].forEach((l, i) => g.fillText(l, 60, 80 + i * 80))
  const png = await new Promise((ok) => c.toBlob(ok, 'image/png'))
  const t0 = performance.now()
  const o = await hooks.extract(png)
  const ox = o.extraction
  step('5c OCR of a photographed receipt', ox.source === 'ocr' && ox.total && ox.total.value === 1800, {
    ms: Math.round(performance.now() - t0), total: ox.total, number: ox.receiptNumber, date: ox.purchaseDate, text: o.text.slice(0, 200),
  })

  // A customer and their registration in one sentence, one confirmation.
  const counts = async () => {
    const x = await call('records')
    return { customers: x.customers.length, vehicles: x.vehicles.length, all: x }
  }
  const c0 = await counts()
  const said = 'Add James Wilson, phone 07700 900123, number plate GK53 UJL.'
  const p1 = await call('preview', { action: fromSaid(said), source: 'chat' })
  const one = p1.changes.length === 1 && p1.changes[0].type === 'vehicle' && p1.title === 'Add vehicle to existing customer' && !p1.blocked && !p1.requiresAck
  const s1 = await call('commit', { planId: p1.planId })
  const c1 = await counts()
  const gk = c1.all.vehicles.find((x) => x.registration === 'GK53 UJL')
  step('C1 combined command matches the existing James Wilson and links GK53 UJL in one confirmation', one && gk && gk.customerId === cusId && c1.customers === c0.customers && c1.vehicles === c0.vehicles + 1, {
    title: p1.title, changes: p1.changes.length, summary: s1.summary,
  })
  const p2 = await call('preview', { action: fromSaid('Add Sarah Jones, phone 07700 900456, she drives GK53 UJM'), source: 'chat' })
  const s2 = await call('commit', { planId: p2.planId })
  const c2 = await counts()
  const sarah = c2.all.customers.find((c) => c.name === 'Sarah Jones')
  const gm = c2.all.vehicles.find((x) => x.registration === 'GK53 UJM')
  step('C2 new customer and vehicle created and linked in one save', p2.changes.length === 2 && sarah && gm && gm.customerId === sarah.id && c2.customers === c1.customers + 1 && c2.vehicles === c1.vehicles + 1 && new Set(c2.all.activity.filter((a) => a.opId === s2.opId).map((a) => a.recordId)).size === 2, { summary: s2.summary })
  const d1 = await call('preview', { action: fromSaid(said), source: 'chat' })
  const d2 = await call('preview', { action: fromSaid('Add Tom Brown, phone 07700 900321, reg GK53 UJL'), source: 'chat' })
  const d3 = await tryCall('preview', { action: fromSaid('Add Tom Brown, phone 07700 900456, reg GK53 UJN'), source: 'chat' })
  step('C3 duplicates: same plate blocked for its owner and for anyone else; a phone on file for someone else is never linked', Boolean(d1.blocked) && Boolean(d2.blocked) && !d3.ok && d3.error.code === 'ambiguous', {
    sameOwner: d1.blocked, otherOwner: d2.blocked, phoneClash: d3.ok ? 'planned!' : d3.error.message,
  })
  const p4 = await call('preview', { action: fromSaid('Add Amy Green, phone 07700 900777, reg GK53 UJP'), source: 'chat' })
  await call('cancel', { planId: p4.planId })
  const late = await tryCall('commit', { planId: p4.planId })
  const c4 = await counts()
  step('C4 cancelled combined preview saves nothing', !late.ok && late.error.code === 'expired' && c4.customers === c2.customers && c4.vehicles === c2.vehicles)
  // The same sentence spoken (Windows SAPI) and transcribed on this machine.
  if (heard) {
    const m = hooks.match(heard)
    r.voice = { heard, parsed: m && m.kind === 'action' ? m.action : null }
  }

  // A malformed workbook is refused and the open one is untouched.
  const bad = await tryCall('importWorkbook', { name: 'bad.xlsx', bytes: new TextEncoder().encode('PK\u0003\u0004 not really') })
  const still = await call('status')
  step('8 malformed workbook rejected', !bad.ok && still.active.id === r.workbookId)

  r.ok = r.steps.every((s) => s.ok)
  return r
}

/**
 * Microsoft Excel, driven over COM from PowerShell: hold the workbook open
 * and check JARVIS refuses to write, then reopen an exported copy and read
 * the values back. Only run when Excel is installed.
 */
async function excelChecks(garage, workbookId, log) {
  const { execFile } = require('node:child_process')
  const ps = (script, ms = 90000) =>
    new Promise((ok) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: ms, windowsHide: true }, (err, stdout, stderr) =>
        ok({ code: err ? err.code ?? 1 : 0, out: String(stdout).trim(), err: String(stderr).trim().slice(0, 500) }),
      )
    })
  const r = { steps: [] }
  const step = (name, ok, detail) => r.steps.push({ name, ok: Boolean(ok), ...(detail ? { detail } : {}) })
  const host = await garage.host()
  const file = path.join(garage.root, 'workbooks', `${workbookId}.xlsx`)
  const q = (p) => p.replace(/'/g, "''")

  // 1. Excel holds the managed workbook open: a confirmed change must be refused, and the file unchanged.
  const holder = require('node:child_process').spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', `$x = New-Object -ComObject Excel.Application; $x.DisplayAlerts = $false; $wb = $x.Workbooks.Open('${q(file)}', 0, $false); Write-Output 'open'; Start-Sleep -Seconds 25; $wb.Close($false); $x.Quit()`],
    { windowsHide: true },
  )
  const opened = await new Promise((ok) => {
    const t = setTimeout(() => ok(false), 60000)
    holder.stdout.on('data', (d) => {
      if (String(d).includes('open')) {
        clearTimeout(t)
        ok(true)
      }
    })
    holder.on('exit', () => ok(false))
  })
  if (!opened) {
    step('excel available', false)
    return r
  }
  const before = fs.readFileSync(file)
  const plan = await host.call('preview', { action: { type: 'add_customer', customer: { name: 'Locked Out' } } })
  const commit = plan.ok ? await host.call('commit', { planId: plan.result.planId }) : plan
  step('locked by Excel: write refused', !commit.ok && commit.error.code === 'locked', commit.ok ? 'saved!' : commit.error.code)
  const both = { type: 'add_customer_vehicle', customer: { name: 'Locked Combined', phone: '07700 900888' }, vehicle: { registration: 'GK53 UJR' } }
  const pb = await host.call('preview', { action: both })
  const cb = pb.ok ? await host.call('commit', { planId: pb.result.planId }) : pb
  step('locked by Excel: combined customer-and-vehicle save refused', !cb.ok && cb.error.code === 'locked', cb.ok ? 'saved!' : cb.error.code)
  step('locked by Excel: file unchanged', Buffer.compare(before, fs.readFileSync(file)) === 0)
  await new Promise((ok) => holder.on('exit', ok))
  const after = await host.call('records')
  step('locked by Excel: neither the customer nor the vehicle was written', after.ok && !after.result.customers.some((c) => c.name === 'Locked Combined') && !after.result.vehicles.some((x) => x.registration === 'GK53 UJR'))
  const pb2 = await host.call('preview', { action: both })
  const cb2 = pb2.ok ? await host.call('commit', { planId: pb2.result.planId }) : pb2
  step('after Excel closes: combined save succeeds', cb2.ok && cb2.result.changes.length === 2, cb2.ok ? cb2.result.summary : cb2.error)

  // After Excel lets go, the same kind of change goes through.
  const p2 = await host.call('preview', { action: { type: 'add_customer', customer: { name: 'After Unlock' } } })
  const c2 = p2.ok ? await host.call('commit', { planId: p2.result.planId }) : p2
  step('after Excel closes: write succeeds', c2.ok, c2.ok ? undefined : c2.error)

  // 2. Export, then reopen the export in Excel and read it back.
  const dest = path.join(require('node:os').tmpdir(), `jarvis-garage-export-${Date.now()}.xlsx`)
  await host.store.exportTo({ dest })
  const read = await ps(`
    $ErrorActionPreference = 'Stop'
    $x = New-Object -ComObject Excel.Application; $x.DisplayAlerts = $false
    try {
      $wb = $x.Workbooks.Open('${q(dest)}', 0, $true)
      $names = @(); foreach ($s in $wb.Worksheets) { $names += $s.Name }
      $c = $wb.Worksheets.Item('Customers'); $v = $wb.Worksheets.Item('Vehicles'); $p = $wb.Worksheets.Item('Purchases')
      $o = [ordered]@{
        sheets = $names
        name = $c.Range('B2').Text; phone = $c.Range('C2').Text; phoneFormat = $c.Range('C2').NumberFormat
        reg = $v.Range('C2').Text; mileage = $v.Range('H2').Value2
        total = $p.Range('J2').Value2; totalText = $p.Range('J2').Text; date = $p.Range('D2').Text; dateIsNumber = ($p.Range('D2').Value2 -is [double])
        hasFormula = $c.Range('B2').HasFormula
        gkOwner = ''; gkOwnerName = ''
      }
      $hit = $v.Range('C:C').Find('GK53 UJL')
      if ($hit) {
        $o.gkOwner = $v.Cells($hit.Row, 2).Text
        $who = $c.Range('A:A').Find($o.gkOwner)
        if ($who) { $o.gkOwnerName = $c.Cells($who.Row, 2).Text }
      }
      $wb.Close($false)
      $o | ConvertTo-Json -Compress
    } finally { $x.Quit() }
  `)
  let got = null
  try {
    got = JSON.parse(read.out)
  } catch {
    got = null
  }
  step('10 export reopens in Excel', got && got.sheets.join(',') === 'Customers,Vehicles,Purchases,Activity Log', got ?? read)
  step('combined add reads back in Excel: GK53 UJL owned by James Wilson', got && /^CUS-/.test(got.gkOwner) && got.gkOwnerName === 'James Wilson', got && { owner: got.gkOwner, name: got.gkOwnerName })
  step('10 values intact in Excel', got && got.name === 'James Wilson' && got.phone === '07700 900123' && got.phoneFormat === '@' && got.reg === 'AB18 XYZ' && got.mileage === 87000 && got.total === 70.18 && got.dateIsNumber && got.date === '12/03/2025', got)

  // 3. A workbook Excel itself has saved must still be one JARVIS can write:
  //    the import checks every sheet's XML for content it cannot keep, and
  //    what Excel adds on a plain save must not trip that.
  const resaved = path.join(require('node:os').tmpdir(), `jarvis-garage-excel-saved-${Date.now()}.xlsx`)
  const save = await ps(`
    $ErrorActionPreference = 'Stop'
    $x = New-Object -ComObject Excel.Application; $x.DisplayAlerts = $false
    try {
      $wb = $x.Workbooks.Open('${q(dest)}', 0, $true)
      $wb.Worksheets.Item('Customers').Range('H2').Value2 = 'Edited in Excel'
      $wb.SaveAs('${q(resaved)}', 51)
      $wb.Close($false)
      Write-Output 'saved'
    } finally { $x.Quit() }
  `)
  if (save.out.includes('saved')) {
    const imp = await host.call('importWorkbook', { name: 'Saved by Excel.xlsx', bytes: new Uint8Array(fs.readFileSync(resaved)) })
    const a = imp.ok ? imp.result.active : null
    step('Excel-saved workbook imports writable', a && a.writable, a ? { blockers: a.blockers, problems: a.problems, warnings: a.warnings } : imp.error)
    const p3 = a ? await host.call('preview', { action: { type: 'add_customer', customer: { name: 'After Excel Save' } } }) : null
    const c3 = p3 && p3.ok ? await host.call('commit', { planId: p3.result.planId }) : p3
    step('Excel-saved workbook accepts a write', c3 && c3.ok, c3 && !c3.ok ? c3.error : undefined)
  } else step('Excel-saved workbook imports writable', false, save)

  log.info('garage excel checks done')
  r.exported = dest
  r.ok = r.steps.every((s) => s.ok)
  return r
}

function clipsFrom(dir) {
  if (!dir) return []
  return fs
    .readdirSync(dir)
    .filter((f) => /^jarvis_t\d+\.wav$/.test(f))
    .sort()
    .map((f) => ({ name: f, b64: fs.readFileSync(path.join(dir, f)).toString('base64') }))
}

async function runSelfTest({ win, out, audioDir, sttDevice, sttModel, askText, bridgeUrl, garage, extra, log }) {
  const started = Date.now()
  let report
  try {
    // Watch the ignition screen from the start. Clap-to-start listens to the
    // real microphone the whole time the screen is up, so a sharp sound in
    // the room can power the app up before the boot check gets to the button;
    // when that happens the report says so, and when, instead of failing on
    // a missing button.
    await win.webContents.executeJavaScript(`(() => {
      const w = (window.__selftestIgnition = {
        shownAtStart: Boolean(document.querySelector('button.ignition')),
        goneAtMs: null,
        clapsWhenGone: null,
      })
      const t0 = performance.now()
      const mo = new MutationObserver(() => {
        if (w.goneAtMs === null && !document.querySelector('button.ignition')) {
          w.goneAtMs = Math.round(performance.now() - t0)
          w.clapsWhenGone = window.__clap ? window.__clap.claps : null
          mo.disconnect()
        }
      })
      mo.observe(document.body, { childList: true, subtree: true })
    })()`, true)
    // Proof the interface itself rendered, not only that the page loaded:
    // the ignition screen, then power up as a user would and let the boot
    // sequence, the reactor and the voice loop start. First, before anything
    // else touches the microphone: opening a second stream on it (the
    // microphone check below) has been heard as a clap, and the garage and
    // Excel steps add a minute or more of Excel starting and stopping.
    const base = out.replace(/\.json$/i, '')
    const shots = [`${base}-ignition.png`, `${base}-running.png`]
    fs.writeFileSync(shots[0], (await win.webContents.capturePage()).toPNG())
    const booted = await win.webContents.executeJavaScript(`(async () => {
      const w = window.__selftestIgnition || {}
      const button = document.querySelector('button.ignition')
      let poweredBy = 'click'
      if (button) button.click()
      else if (w.shownAtStart && w.clapsWhenGone > 0) poweredBy = 'clap'
      else return { error: 'no ignition button', ignition: w }
      await new Promise((r) => setTimeout(r, 16000))
      const v = window.__voice || {}
      return {
        poweredBy,
        ...(poweredBy === 'clap' ? { clapAtMs: w.goneAtMs } : {}),
        voiceEngine: v.engine,
        voiceRunning: v.running,
        voiceError: v.lastError,
        canvas: Boolean(document.querySelector('canvas')),
      }
    })()`, true)
    fs.writeFileSync(shots[1], (await win.webContents.capturePage()).toPNG())

    const clips = clipsFrom(audioDir)
    const page = await win.webContents.executeJavaScript(
      `(${inPage.toString()})(${JSON.stringify(clips)}, ${JSON.stringify(bridgeUrl)}, ${JSON.stringify(sttDevice || '')}, ${JSON.stringify(askText || '')}, ${JSON.stringify(sttModel || '')})`,
      true,
    )

    try {
      // jarvis_t4.wav is the garage sentence (PHRASES[4] in scripts/selftest-win.mjs).
      const heard = page.localStt && page.localStt.clips ? (page.localStt.clips.find((c) => c.clip === 'jarvis_t4.wav') || {}).text : null
      page.garage = await win.webContents.executeJavaScript(`(${garageInPage.toString()})(${JSON.stringify(heard || null)})`, true)
    } catch (err) {
      page.garage = { error: String(err && err.message ? err.message : err) }
    }
    if (garage && page.garage && page.garage.workbookId && process.platform === 'win32') {
      try {
        page.garageExcel = await excelChecks(garage, page.garage.workbookId, log)
      } catch (err) {
        page.garageExcel = { error: String(err && err.stack ? err.stack : err) }
      }
    }
    report = { ok: true, page, booted, screenshots: shots }
  } catch (err) {
    report = { ok: false, error: String(err && err.stack ? err.stack : err) }
  }
  report = { ...report, ...extra(), seconds: Math.round((Date.now() - started) / 1000) }
  fs.writeFileSync(out, JSON.stringify(report, null, 2))
  log.info(`self-test written to ${out}`)
  return report
}

module.exports = { runSelfTest }
