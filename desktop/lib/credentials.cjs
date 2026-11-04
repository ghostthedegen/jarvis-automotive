'use strict'
/**
 * The AI credential for this installation, kept on this PC only, encrypted.
 *
 * Electron's safeStorage encrypts with Windows DPAPI under the signed-in
 * Windows user, so the file (%APPDATA%\JARVIS\ai-credential.json) is useless
 * copied to another account or PC. Nothing is ever written in plain text: with
 * no encryption available the credential is refused, not stored.
 *
 * Two kinds (see bridge/providers/index.mjs):
 *   token   a per-installation token for the JARVIS AI service — what a garage
 *           is given; revocable without touching anyone else's PC
 *   apiKey  an Anthropic API key, for a developer testing on their own PC
 *
 * Neither is ever in the installer. Until a sign-in screen exists, one is
 * provided by launching JARVIS once with JARVIS_AI_TOKEN (or, for a developer,
 * JARVIS_AI_API_KEY) set: it is encrypted here and removed from the process
 * environment before anything else starts.
 */

const fs = require('node:fs')
const path = require('node:path')

const KINDS = new Set(['token', 'apiKey'])
const VALUE = /^[\x21-\x7e]{20,512}$/

function createCredentialStore({ dir, safeStorage, log }) {
  const file = path.join(dir, 'ai-credential.json')

  function available() {
    try {
      return safeStorage.isEncryptionAvailable()
    } catch {
      return false
    }
  }

  return {
    file,

    /** { kind, value } or null. Never throws; never logs the value. */
    load() {
      let raw
      try {
        raw = JSON.parse(fs.readFileSync(file, 'utf8'))
      } catch (err) {
        if (err?.code !== 'ENOENT') log.warn('AI credential file unreadable; AI will be unavailable')
        return null
      }
      if (!raw || !KINDS.has(raw.kind) || typeof raw.data !== 'string' || !available()) return null
      try {
        const value = safeStorage.decryptString(Buffer.from(raw.data, 'base64'))
        return VALUE.test(value) ? { kind: raw.kind, value } : null
      } catch {
        // Another Windows user's file, or a copy from another PC.
        log.warn('AI credential could not be decrypted on this account; AI will be unavailable')
        return null
      }
    },

    /** Encrypt and store. False (and nothing written) when it cannot be encrypted. */
    save({ kind, value }) {
      if (!KINDS.has(kind) || typeof value !== 'string' || !VALUE.test(value)) return false
      if (!available()) {
        log.warn('Windows encryption is unavailable, so the AI credential was not stored')
        return false
      }
      try {
        const data = safeStorage.encryptString(value).toString('base64')
        fs.mkdirSync(dir, { recursive: true })
        const tmp = `${file}.${process.pid}.tmp`
        fs.writeFileSync(tmp, JSON.stringify({ v: 1, kind, data, savedAt: new Date().toISOString() }), { mode: 0o600 })
        fs.renameSync(tmp, file)
      } catch (err) {
        // A full disk or a refused write must not stop JARVIS starting.
        log.warn(`AI credential could not be stored (${err?.code ?? err?.name ?? 'error'})`)
        return false
      }
      log.info(`AI credential stored (${kind === 'token' ? 'installation token' : 'API key, developer testing'})`)
      return true
    },

    /** What is stored, for Settings: its kind only, never the value. */
    info() {
      const c = this.load()
      return { stored: !!c, kind: c?.kind ?? null, encryption: available() }
    },

    /** Forget the stored credential. True when none is left. */
    clear() {
      try {
        fs.rmSync(file, { force: true })
      } catch (err) {
        log.warn(`AI credential could not be removed (${err?.code ?? err?.name ?? 'error'})`)
        return false
      }
      log.info('AI credential removed')
      return true
    },

    /**
     * Take a credential handed over in the environment, store it, and remove
     * it from this process's environment either way.
     */
    importFromEnv(env = process.env) {
      const token = env.JARVIS_AI_TOKEN
      const apiKey = env.JARVIS_AI_API_KEY
      delete env.JARVIS_AI_TOKEN
      delete env.JARVIS_AI_API_KEY
      if (token) return this.save({ kind: 'token', value: token.trim() })
      if (apiKey) return this.save({ kind: 'apiKey', value: apiKey.trim() })
      return false
    },
  }
}

module.exports = { createCredentialStore }
