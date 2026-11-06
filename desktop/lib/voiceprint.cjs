'use strict'
/**
 * The Voice ID profile (src/lib/speaker.ts), kept on this PC only, encrypted.
 *
 * A profile is a voice signature: 256 numbers averaged from the enrolment
 * phrases, with the model it was made by and the match threshold. It is not a
 * recording and cannot be played back, but it is biometric data about the
 * person who enrolled, so it is handled as a secret: encrypted with Windows
 * DPAPI under the signed-in Windows user (Electron safeStorage), written
 * nowhere in plain text, never logged. With no encryption available it is
 * refused, not stored.
 *
 * The file is %APPDATA%\JARVIS\voice-profile.json (voiceprintDir). Deleting
 * it from Settings removes it; enrolling again replaces it.
 *
 * Kept across upgrades and reinstalls, for this Windows user only: it lives in
 * the per-user roaming app-data folder, which neither the installer (per-user,
 * deleteAppDataOnUninstall: false in electron-builder.yml) nor the development
 * install (desktop/scripts/install-dev-win.mjs, which replaces only the
 * program folder) removes. Never in the installer: nothing is ever enrolled at
 * build time. Another Windows account, or a copy on another PC, cannot decrypt
 * it, and a profile it cannot decrypt pauses voice commands rather than
 * admitting every voice.
 */

const fs = require('node:fs')
const path = require('node:path')

const MODEL = /^[a-z0-9][a-z0-9._-]{0,80}$/i

/** The released product's identity (desktop/scripts/stamp-build.mjs, STABLE_IDENTITY). */
const STABLE_APP_ID = 'ai.jarvis.automotive'
/** Its per-user folder under %APPDATA%: where the profile always lives for it. */
const STABLE_DIR = 'JARVIS'

/**
 * Where the voice profile is kept.
 *
 * For the product itself, the same per-user folder whatever the build is
 * called: keyed to its fixed app id, not to the display name userData follows,
 * so a renamed build, a development install and the standalone installer all
 * find the one profile. Test runs (self-test, the Always Ready and voice test
 * profiles, the update-test channel) keep theirs in their own profile, so a
 * test can never read, replace or delete the real one.
 */
function voiceprintDir({ appData, userData, appId, isolated }) {
  if (isolated || appId !== STABLE_APP_ID || !appData) return userData
  return path.join(appData, STABLE_DIR)
}

/** The profile's shape, re-checked here: the page is not the boundary. */
function validate(p) {
  if (!p || typeof p !== 'object' || p.v !== 1) return null
  if (typeof p.model !== 'string' || !MODEL.test(p.model)) return null
  if (!Array.isArray(p.vector) || p.vector.length < 64 || p.vector.length > 1024) return null
  if (!p.vector.every((n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 1)) return null
  const threshold = typeof p.threshold === 'number' && Number.isFinite(p.threshold) ? Math.min(0.75, Math.max(0.25, p.threshold)) : 0.4
  const clips = Number.isInteger(p.clips) && p.clips >= 0 && p.clips <= 100 ? p.clips : 0
  const enrolledAt = typeof p.enrolledAt === 'string' && p.enrolledAt.length <= 40 ? p.enrolledAt : ''
  // Which audio path it was enrolled through (src/lib/speaker.ts, PROFILE_AUDIO).
  // Kept as it is: an older profile, without one, is never given one here.
  const audio = Number.isInteger(p.audio) && p.audio > 0 && p.audio < 1000 ? { audio: p.audio } : {}
  return { v: 1, model: p.model, vector: p.vector.map(Number), clips, threshold, enrolledAt, ...audio }
}

function createVoiceprintStore({ dir, safeStorage, log }) {
  const file = path.join(dir, 'voice-profile.json')

  function available() {
    try {
      return safeStorage.isEncryptionAvailable()
    } catch {
      return false
    }
  }

  return {
    file,

    /**
     * { encryption, profile|null, unreadable }. `unreadable` is true when a
     * profile file exists but cannot be used — corrupt, another account's, or
     * encryption gone. That is not "no profile": the page fails closed on it
     * (voice commands paused) rather than letting every voice through, until
     * the profile is deleted or re-enrolled. Never throws; never logs it.
     */
    load() {
      const encryption = available()
      const unusable = (why) => {
        log.warn(`Voice ID profile ${why}; voice commands are paused until it is deleted or re-enrolled`)
        return { encryption, profile: null, unreadable: true }
      }
      let raw
      try {
        raw = JSON.parse(fs.readFileSync(file, 'utf8'))
      } catch (err) {
        if (err?.code === 'ENOENT') return { encryption, profile: null, unreadable: false }
        return unusable('file unreadable')
      }
      if (!raw || typeof raw.data !== 'string') return unusable('file malformed')
      if (!encryption) return unusable('cannot be decrypted: Windows encryption is unavailable')
      let profile
      try {
        profile = validate(JSON.parse(safeStorage.decryptString(Buffer.from(raw.data, 'base64'))))
      } catch {
        // Another Windows user's file, or a copy from another PC.
        return unusable('could not be decrypted on this account')
      }
      return profile ? { encryption, profile, unreadable: false } : unusable('is not a valid profile')
    },

    /** Encrypt and store. Nothing is written when it cannot be encrypted. */
    save(profile) {
      const p = validate(profile)
      if (!p) return { ok: false, message: 'That is not a voice profile.' }
      if (!available()) {
        log.warn('Windows encryption is unavailable, so the Voice ID profile was not stored')
        return { ok: false, message: 'Not saved: Windows could not encrypt it for this user. Nothing was written.' }
      }
      try {
        const data = safeStorage.encryptString(JSON.stringify(p)).toString('base64')
        fs.mkdirSync(dir, { recursive: true })
        const tmp = `${file}.${process.pid}.tmp`
        fs.writeFileSync(tmp, JSON.stringify({ v: 1, data, savedAt: new Date().toISOString() }), { mode: 0o600 })
        fs.renameSync(tmp, file)
      } catch (err) {
        log.warn(`Voice ID profile could not be stored (${err?.code ?? err?.name ?? 'error'})`)
        return { ok: false, message: 'Not saved: the file could not be written.' }
      }
      log.info(`Voice ID profile stored (${p.clips} phrases, threshold ${p.threshold})`)
      return { ok: true, message: 'Saved, encrypted for this Windows user.' }
    },

    /** Forget the profile. */
    clear() {
      try {
        fs.rmSync(file, { force: true })
      } catch (err) {
        log.warn(`Voice ID profile could not be removed (${err?.code ?? err?.name ?? 'error'})`)
        return { ok: false, message: 'The voice profile could not be removed; see main.log.' }
      }
      log.info('Voice ID profile removed')
      return { ok: true, message: 'Voice profile deleted. Voice commands are no longer checked against your voice.' }
    },
  }
}

module.exports = { createVoiceprintStore, validate, voiceprintDir, STABLE_APP_ID }
