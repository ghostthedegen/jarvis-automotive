import test from 'node:test';
import assert from 'node:assert/strict';
import { EASE_OUT, MOVED_OFFSET, PANEL_DUR, RISE_PX, SCALE_FROM, bezier, closeTable, openTable, closeEnd, freshScene, openEnd, panelStart, phaseTime, reduce, sceneAt, transition, visuals } from '../src/ftimeline.js';
import { slotsFor } from '../src/panels.js';

const FIRST = ['summary', 'video', 'preview', 'growth'];
const IDS = [...FIRST, 'findings', 'sources'];
const O = { first: FIRST, ids: IDS, motion: 'full' };
const states = (scene) => Object.fromEntries(Object.entries(scene.pm.panels).map(([k, v]) => [k, v.s]));

test('panels appear one at a time: staggered starts, each 250ms, 120ms apart from t=0, the strip after the last, then settled', () => {
  const cues = transition('opening', O);
  const shows = cues.filter((c) => c.action && c.action.type === 'show');
  assert.deepEqual(shows.map((c) => c.action.id), FIRST);
  assert.deepEqual(shows.map((c) => c.action.slot), slotsFor(4));
  for (let i = 1; i < shows.length; i++) assert.equal(shows[i].at - shows[i - 1].at, 120);
  assert.deepEqual(shows.map((c) => c.at), [0, 120, 240, 360]);
  assert.deepEqual([PANEL_DUR, RISE_PX, SCALE_FROM, EASE_OUT], [250, 8, 0.96, [0.2, 0.7, 0.2, 1]]);
  const settled = cues.find((c) => c.id === 'settled');
  assert.equal(settled.next, 'panels');
  assert.ok(settled.at >= panelStart('full', 3) + PANEL_DUR + 200);
  const ats = cues.map((c) => c.at);
  assert.deepEqual(ats, [...ats].sort((a, b) => a - b));
});

test('three panels use the three-slot set; reduced motion is faster and fade-only', () => {
  const three = transition('opening', { ...O, first: ['summary', 'video', 'preview'] }).filter((c) => c.action && c.action.type === 'show');
  assert.deepEqual(three.map((c) => c.action.slot), ['ul', 'ur', 'bc']);
  assert.ok(openEnd('reduce', 4) < openEnd('full', 4));
  assert.ok(closeEnd('reduce', 4) < closeEnd('full', 4));
});

test('opening at time t shows exactly the panels whose cue time has passed', () => {
  assert.deepEqual(Object.values(states(sceneAt('opening', 0, O))).filter((s) => s !== 'hidden'), ['appearing']);
  assert.deepEqual(Object.values(states(sceneAt('opening', 119, O))).filter((s) => s !== 'hidden'), ['appearing']);
  const s = states(sceneAt('opening', 620, O));
  assert.deepEqual([s.summary, s.video, s.preview, s.growth], ['open', 'open', 'open', 'open']);
  const m = states(sceneAt('opening', 125, O));
  assert.deepEqual([m.summary, m.video, m.preview, m.growth], ['appearing', 'appearing', 'hidden', 'hidden']);
  assert.equal(sceneAt('opening', 'end', O).phase, 'open');
  assert.equal(sceneAt('opening', 0, O).cards, 'ready');
});

test('panels, expanded, moved, minimised, strip-extras, video, closing are the documented deep-link scenes', () => {
  const p = sceneAt('panels', 'end', O);
  assert.deepEqual([p.phase, ...FIRST.map((id) => p.pm.panels[id].s)], ['open', 'open', 'open', 'open', 'open']);
  assert.equal(p.pm.panels.findings.s, 'hidden');
  assert.equal(sceneAt('expanded', 'end', O).pm.expanded, 'summary');
  assert.equal(sceneAt('expanded', 'end', { ...O, win: 'video' }).pm.expanded, 'video');
  const ex = sceneAt('expanded', 'end', { ...O, win: 'findings' });
  assert.deepEqual([ex.pm.expanded, ex.pm.panels.findings.s], ['findings', 'expanded']);
  assert.deepEqual(sceneAt('moved', 'end', O).pm.panels.summary.off, MOVED_OFFSET);
  assert.equal(sceneAt('minimised', 'end', O).pm.panels.video.s, 'min');
  assert.equal(sceneAt('minimised', 'end', { ...O, win: 'preview' }).pm.panels.preview.s, 'min');
  const se = sceneAt('strip-extras', 'end', { ...O, pick: () => 'bc' });
  assert.deepEqual([se.pm.panels.findings.s, se.pm.panels.findings.slot], ['open', 'bc']);
  assert.equal(sceneAt('strip-extras', 'end', { ...O, win: 'sources' }).pm.panels.sources.s, 'open');
  assert.deepEqual(sceneAt('video', 1500, O).video, { playing: true, t: 1500 });
  assert.equal(sceneAt('closing', 100, O).phase, 'closing');
  assert.equal(sceneAt('closing', 'end', O).phase, 'closed');
  assert.equal(sceneAt('nonsense', 'end', O).phase, 'closed');
});

test('an unknown or wrong ?win falls back to a panel that exists', () => {
  assert.equal(sceneAt('expanded', 'end', { ...O, win: 'nope' }).pm.expanded, 'summary');
  assert.equal(sceneAt('expanded', 'end', { first: ['video', 'preview'], ids: ['video', 'preview'] }).pm.expanded, 'video');
});

test('visuals: panels rise in order; settled = all 1; closed = all 0; closing runs back to 0', () => {
  assert.deepEqual(visuals('open', 0, 'full', 4), { pn: [1, 1, 1, 1], strip: 1 });
  assert.deepEqual(visuals('closed', 0, 'full', 4), { pn: [0, 0, 0, 0], strip: 0 });
  const v = visuals('opening', 300, 'full', 4);
  assert.ok(v.pn[0] > 0.9 && v.pn[1] > 0 && v.pn[1] < 1 && v.pn[2] > 0 && v.pn[2] < v.pn[1] && v.pn[3] === 0 && v.strip === 0);
  const end = visuals('opening', phaseTime('opening', 'end', 'full', 4), 'full', 4);
  assert.deepEqual(end.pn, [1, 1, 1, 1]);
  assert.equal(end.strip, 1);
  assert.deepEqual(visuals('closing', closeEnd('full', 4), 'full', 4), { pn: [0, 0, 0, 0], strip: 0 });
  for (let t = 0; t < 2000; t += 100) { const a = visuals('opening', t, 'full', 4); const b = visuals('opening', t + 100, 'full', 4); a.pn.forEach((x, i) => assert.ok(b.pn[i] >= x)); }
});

test('reduce applies patches and actions, and dispose returns a fresh closed scene', () => {
  let s = freshScene(IDS);
  s = reduce(s, { id: 'a', patch: { phase: 'opening' }, action: { type: 'show', id: 'summary', slot: 'ul' } });
  assert.deepEqual([s.phase, s.pm.panels.summary.s], ['opening', 'appearing']);
  const gone = reduce(s, { effect: 'dispose' });
  assert.deepEqual([gone.phase, gone.pm.panels.summary.s], ['closed', 'hidden']);
});

test('the research card cues are the unchanged ones: progress then ready; auto adds the present cue', () => {
  assert.deepEqual(transition('progress', O).map((c) => c.id), ['card', 'done']);
  assert.deepEqual(transition('ready', O).map((c) => c.id), ['card']);
  assert.deepEqual(transition('ready', { ...O, auto: true }).map((c) => c.id), ['card', 'auto-present']);
});

test('the appear curve is the CSS ease-out: monotone, no overshoot, ends exactly at 1; each panel takes 250ms', () => {
  assert.equal(bezier(0), 0);
  assert.ok(Math.abs(bezier(1) - 1) < 1e-6);
  let prev = 0;
  for (let x = 0; x <= 1.0001; x += 0.01) { const y = bezier(x); assert.ok(y >= prev - 1e-9 && y <= 1 + 1e-9); prev = y; }
  assert.ok(Math.abs(bezier(0.5) - 0.93) < 0.02);
  assert.equal(visuals('opening', 0, 'full', 4).pn[0], 0);
  assert.equal(visuals('opening', 250, 'full', 4).pn[0], 1);
  assert.equal(visuals('opening', 120, 'full', 4).pn[1], 0);
  assert.equal(visuals('opening', 370, 'full', 4).pn[1], 1);
});

test('closing is a quick opacity fade: 140ms (reduced 90ms), all panels together, then removal', () => {
  assert.deepEqual([closeTable('full').dur, closeTable('full').stagger, closeTable('reduce').dur], [140, 0, 90]);
  assert.ok(closeEnd('full', 6) <= 200 && closeEnd('reduce', 6) <= 120);
  const v = visuals('closing', 70, 'full', 4);
  assert.ok(v.pn.every((p) => p === v.pn[0] && p > 0 && p < 1));
  assert.deepEqual(visuals('closing', 140, 'full', 4).pn, [0, 0, 0, 0]);
});

test('reduced motion: fade at most 120ms, stagger kept, no travel timings above the fade', () => {
  const o = openTable('reduce');
  assert.ok(o.dur <= 120);
  assert.equal(o.stagger, 120);
  assert.ok(openTable('full').dur === 250 && openTable('full').start === 0);
});

test('reduced-motion frozen opacity progresses linearly for opening and closing', () => {
  assert.deepEqual(visuals('opening', 60, 'reduce', 2).pn, [0.5, 0]);
  assert.equal(visuals('opening', 300, 'reduce', 2).strip, 0.5);
  assert.deepEqual(visuals('closing', 45, 'reduce', 2), { pn: [0.5, 0.5], strip: 0.5 });
});
