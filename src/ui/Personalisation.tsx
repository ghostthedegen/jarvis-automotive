import { useEffect, useState, type KeyboardEvent } from 'react'
import { NAME_FREQUENCIES, NAME_MAX, cleanName, useOwner } from '../lib/owner'
import { greetingLine, speechSamples } from '../lib/address'
import { previewVoice, stopPreview } from '../lib/tts'

/**
 * Settings → Personalisation: what JARVIS calls the owner, and how often.
 * Kept on this PC for this Windows user. Being the owner changes how JARVIS
 * speaks and nothing else: no confirmation, check or permission depends on it.
 */
export function Personalisation() {
  const profile = useOwner((s) => s.profile)
  const update = useOwner((s) => s.update)
  // Typed freely, saved when the field is left: a name can have a space in it.
  const [name, setName] = useState(profile.preferredName)
  const [address, setAddress] = useState(profile.formOfAddress)
  const [playing, setPlaying] = useState<'' | 'greeting' | 'samples'>('')

  useEffect(() => setName(profile.preferredName), [profile.preferredName])
  useEffect(() => setAddress(profile.formOfAddress), [profile.formOfAddress])
  useEffect(() => stopPreview, [])

  const saveName = () => update({ preferredName: cleanName(name) })
  const saveAddress = () => update({ formOfAddress: cleanName(address) })
  const onEnter = (save: () => void) => (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') save()
  }

  const play = async (which: 'greeting' | 'samples') => {
    if (playing) {
      stopPreview()
      setPlaying('')
      return
    }
    // What is in the fields now, even if not yet saved.
    const p = { ...profile, preferredName: cleanName(name), formOfAddress: cleanName(address) }
    setPlaying(which)
    await previewVoice(which === 'greeting' ? [greetingLine(p)] : speechSamples(p).map((s) => s.text))
    setPlaying('')
  }

  return (
    <section className="ax-panel ax-set-section" aria-labelledby="set-personal" data-testid="personalisation">
      <h2 className="ax-h" id="set-personal">
        Personalisation
      </h2>
      <label className="ax-field">
        <span>Preferred name</span>
        <input
          className="ax-set-text"
          type="text"
          value={name}
          maxLength={NAME_MAX}
          placeholder="Your name"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setName(e.target.value)}
          onBlur={saveName}
          onKeyDown={onEnter(saveName)}
        />
        <small>Relationship: Owner. Used for how JARVIS speaks to you, nothing else.</small>
      </label>
      <label className="ax-field">
        <span>Form of address</span>
        <input
          className="ax-set-text"
          type="text"
          value={address}
          maxLength={NAME_MAX}
          placeholder={profile.preferredName || 'Same as your name'}
          autoComplete="off"
          spellCheck={false}
          disabled={profile.formalAddress}
          onChange={(e) => setAddress(e.target.value)}
          onBlur={saveAddress}
          onKeyDown={onEnter(saveAddress)}
        />
        <small>{profile.formalAddress ? 'Formal address is on, so JARVIS says “sir”.' : 'What JARVIS calls you out loud. Leave blank to use your name.'}</small>
      </label>
      <div className="ax-field">
        <span>Name frequency</span>
      </div>
      <div className="ax-mode-pair ax-set-freq" role="radiogroup" aria-label="Name frequency">
        {NAME_FREQUENCIES.map((f) => (
          <button
            key={f.id}
            type="button"
            role="radio"
            aria-checked={profile.nameFrequency === f.id}
            className={`ax-mode ${profile.nameFrequency === f.id ? 'on' : ''}`}
            onClick={() => update({ nameFrequency: f.id })}
            title={f.hint}
          >
            <span className="ax-mode-radio" />
            <span>
              {f.label}
              <small>{f.hint}</small>
            </span>
          </button>
        ))}
      </div>
      <div className="ax-modes ax-set-modes">
        <button
          type="button"
          role="switch"
          aria-checked={profile.formalAddress}
          className={`ax-mode ${profile.formalAddress ? 'on' : ''}`}
          onClick={() => update({ formalAddress: !profile.formalAddress })}
          title="Call you “sir” instead of by name"
        >
          <span className="ax-mode-radio" />
          <span>
            Formal address
            <small>{profile.formalAddress ? 'On · “sir”' : 'Off · your name, now and then'}</small>
          </span>
        </button>
      </div>
      <div className="ax-voice-actions ax-set-personal-actions">
        <button type="button" className="ax-link" disabled={playing === 'samples'} onClick={() => void play('greeting')}>
          {playing === 'greeting' ? 'Stop' : 'Preview greeting'}
        </button>
        <button type="button" className="ax-link" disabled={playing === 'greeting'} onClick={() => void play('samples')}>
          {playing === 'samples' ? 'Stop samples' : 'Play speech samples'}
        </button>
      </div>
      <p className="ax-set-note">Stored on this PC for this Windows user. Your name is never sent to the AI.</p>
    </section>
  )
}
