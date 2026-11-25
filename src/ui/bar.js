// The presentation bar: tray of minimised windows, walkthrough narration, and the controls WALK / ARRANGE / CLOSE ALL.
import { h } from '../dom.js';
import { TITLES } from './window.js';
import { clampText } from './kit.js';

const btn = (act, label, extra = {}) => h('button', { type: 'button', class: `bbtn mono ${extra.cls || ''}`, 'data-act': act, 'data-id': extra.id || null, disabled: extra.disabled, 'aria-label': extra.aria || null }, label);

export function renderBar(model, scene, texts) {
  const w = scene.walk;
  const wm = scene.wm;
  const mins = Object.keys(wm.wins).filter((id) => wm.wins[id] === 'min');
  const chips = mins.map((id) => h('button', { type: 'button', class: 'chip-min mono', 'data-act': 'win-restore', 'data-id': id, 'aria-label': `Restore ${TITLES[id].toLowerCase()}` }, TITLES[id]));
  const open = Object.keys(wm.wins).filter((id) => wm.wins[id] !== 'closed').length;
  const narr = w
    ? [h('span', { class: 'bar-step mono' }, `STEP ${w.step + 1}/${w.ids.length}`), clampText('p', 'bar-narr copy', texts[w.ids[w.step]] || ''),
      h('div', { class: 'bar-walk' }, btn('walk-prev', '‹', { aria: 'Previous step', cls: 'sq' }), btn('walk-pause', w.paused ? '▶' : '‖', { aria: w.paused ? 'Resume' : 'Pause', cls: 'sq' }), btn('walk-next', '›', { aria: 'Next step', cls: 'sq' }))]
    : [h('span', { class: 'bar-hint mono dim' }, `${open} ${open === 1 ? 'WINDOW' : 'WINDOWS'} · ESC CLOSES`)];
  const maxed = !!wm.max;
  return [h('div', { class: 'bar-tray', role: 'group', 'aria-label': 'Minimised windows' }, chips), h('div', { class: 'bar-mid' }, narr),
    h('div', { class: 'bar-ctl' }, btn('walk', w ? 'STOP' : 'WALK', { disabled: maxed || (!w && false), aria: w ? 'Stop walkthrough' : 'Start walkthrough' }), btn('arrange', 'ARRANGE', { aria: 'Restore and arrange all windows' }), btn('close-all', 'CLOSE ALL', { cls: 'warn' }))];
}
