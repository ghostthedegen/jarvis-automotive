import type { WebNote } from '../store'

/**
 * Links and refusals beside an answer.
 *
 * A link is always shown, opened or not: if Chrome blocked the tab this is how
 * the user gets there, and if it opened, the conversation still records where
 * he took them. A refusal names the service and what it said, so "no results"
 * is never confused with "nothing exists". Every href comes from lib/web's
 * fixed table, never from the model.
 */
export function WebNotes({ notes }: { notes: WebNote[] }) {
  return (
    <div className="ax-web">
      {notes.map((n, i) =>
        n.kind === 'link' ? (
          <a key={i} className="ax-web-link" href={n.url} target="_blank" rel="noopener noreferrer">
            <span className="ax-web-label">{n.label}</span>
            <span className="ax-web-state">{n.opened ? 'Opened in a new tab' : 'Pop-up blocked · click to open'}</span>
          </a>
        ) : (
          <div key={i} className="ax-web-denied" role="status">
            <strong>{n.service}</strong> {n.reason}
            {n.status ? ` (HTTP ${n.status})` : ''}. No results were taken from it.
          </div>
        ),
      )}
    </div>
  )
}
