import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fromLoopback, handleGarageHttp } from './garage.mjs'

const TRUSTED = 'http://localhost:5173'
const originAllowed = (o) => o === TRUSTED

/** Just enough of an http request and response for the handler. */
function exchange({ address, origin, body = { op: 'status', args: {} }, type = 'application/json' }) {
  const bytes = Buffer.from(JSON.stringify(body))
  const req = {
    headers: { ...(origin ? { origin } : {}), 'content-type': type },
    socket: { remoteAddress: address },
    destroy() {},
    async *[Symbol.asyncIterator]() {
      yield bytes
    },
  }
  const res = {
    status: 0,
    text: '',
    writeHead(status) {
      this.status = status
    },
    end(text) {
      this.text = String(text ?? '')
    },
  }
  return { req, res }
}

test('only this computer counts as local', () => {
  for (const a of ['127.0.0.1', '127.8.0.1', '::1', '::ffff:127.0.0.1']) assert.equal(fromLoopback(a), true, a)
  for (const a of ['192.168.1.20', '10.0.0.5', '::ffff:192.168.1.20', 'fe80::1', '', undefined, '127.0.0.1.evil']) {
    assert.equal(fromLoopback(a), false, String(a))
  }
})

test('/garage refuses another machine even with a trusted Origin, and a local page without one', async () => {
  // A program on the LAN can send any Origin header it likes.
  const lan = exchange({ address: '192.168.1.20', origin: TRUSTED })
  await handleGarageHttp(lan.req, lan.res, {}, originAllowed)
  assert.equal(lan.res.status, 403)

  const noOrigin = exchange({ address: '127.0.0.1' })
  await handleGarageHttp(noOrigin.req, noOrigin.res, {}, originAllowed)
  assert.equal(noOrigin.res.status, 403)

  const foreign = exchange({ address: '127.0.0.1', origin: 'https://evil.example' })
  await handleGarageHttp(foreign.req, foreign.res, {}, originAllowed)
  assert.equal(foreign.res.status, 403)

  const form = exchange({ address: '127.0.0.1', origin: TRUSTED, type: 'text/plain' })
  await handleGarageHttp(form.req, form.res, {}, originAllowed)
  assert.equal(form.res.status, 415)
})

test('/garage answers the trusted page on this computer', async () => {
  process.env.JARVIS_GARAGE_DIR = mkdtempSync(path.join(tmpdir(), 'jarvis-bridge-garage-'))
  const ok = exchange({ address: '::ffff:127.0.0.1', origin: TRUSTED })
  await handleGarageHttp(ok.req, ok.res, {}, originAllowed)
  assert.equal(ok.res.status, 200)
  assert.deepEqual(JSON.parse(ok.res.text), { ok: true, result: { active: null, workbooks: [] } })
})
