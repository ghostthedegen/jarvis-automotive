'use strict'
// The Always Ready window (always-ready.html). Every change goes to the shell
// at once; what is shown is always what the shell reports back.

const $ = (id) => document.getElementById(id)
const api = window.alwaysReady

function render(s) {
  if (!s) return
  $('enabled').checked = s.enabled
  $('startWithWindows').checked = s.startWithWindows
  $('status').textContent = s.status
  const dot = $('dot')
  dot.className = 'dot'
  if (s.enabled && s.listener === 'listening' && s.listeningWanted) dot.classList.add('on')
  else if (s.enabled && ['blocked', 'no-microphone', 'unavailable', 'failed'].includes(s.listener)) dot.classList.add('warn')
  $('mic').hidden = !(s.enabled && (s.listener === 'blocked' || s.listener === 'no-microphone'))
}

async function change(patch) {
  $('error').textContent = ''
  const next = await api.set(patch)
  if (next?.error) $('error').textContent = next.error
  render(next)
}

$('enabled').addEventListener('change', (e) => void change({ enabled: e.target.checked }))
$('startWithWindows').addEventListener('change', (e) => void change({ startWithWindows: e.target.checked }))
$('mic').addEventListener('click', () => void api.openMicrophoneSettings())
api.onState(render)
void api.get().then(render)
