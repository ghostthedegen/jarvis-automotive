// JARVIS's own research surfaces: the floating progress card and the report-ready prompt. Geometry, copy and
// behaviour follow the real ResearchCard; they are NOT part of the redesign. Owned by the research flow, not the overlay.
import { h } from './dom.js';
import { deriveCounts, formatElapsed, show } from './model.js';
import { STAGE_LABELS, researchAt, stageAt } from './timeline.js';

const STEPS = ['Plan', 'Search', 'Read', 'Check', 'Build'];
const STAGE_CAP = { planning: 'Planning', searching: 'Searching', reading: 'Reading', 'cross-checking': 'Cross-checking', building: 'Building' };
const TASKS = { planning: 'Planning the questions to ask', searching: 'Searching for sources', reading: 'Reading the best sources', 'cross-checking': 'Cross-checking the claims', building: 'Building the report' };

function progressCard(report, counts) {
  const refs = { stage: h('span', { class: 'rs-stage' }, 'Planning'), task: h('p', { class: 'rs-task' }, TASKS.planning),
    steps: STEPS.map((s) => h('span', { class: 'rs-step' }, s)), vals: ['found', 'cited', 'panels', 'elapsed'].map(() => h('dd', null, '—')) };
  const stat = (label, i) => h('div', null, h('dt', null, label), refs.vals[i]);
  const el = h('aside', { class: 'rs-floating', 'aria-label': 'Research', role: 'status', 'aria-live': 'polite', 'data-card': 'progress' },
    h('header', { class: 'rs-card-head' }, h('h2', null, `Research: ${report.topic}`), refs.stage), refs.task,
    h('div', { class: 'rs-steps', 'aria-label': 'Research stages' }, refs.steps),
    h('dl', { class: 'rs-stats' }, stat('Sources found', 0), stat('Sources cited', 1), stat('Panels', 2), stat('Elapsed', 3)),
    h('div', { class: 'rs-actions' }, h('button', { type: 'button', class: 'rs-btn', 'data-act': 'cancel' }, 'Cancel research')));
  const update = (t) => {
    const stage = stageAt(t);
    const r = researchAt(t, { blocks: counts.blocksTotal, sources: report.sources.length });
    refs.stage.textContent = STAGE_CAP[stage];
    refs.task.textContent = TASKS[stage];
    refs.steps.forEach((s, i) => { const idx = STAGE_LABELS.indexOf(stage); s.className = i < idx ? 'rs-step rs-done' : i === idx ? 'rs-step rs-now' : 'rs-step'; });
    [show(r.found), show(r.cited), r.blocks === null ? '—' : `${r.blocks}/${counts.blocksTotal}`, formatElapsed(t)].forEach((v, i) => { refs.vals[i].textContent = v; });
  };
  return { el, update };
}

function readyCard(report, counts) {
  const c = counts;
  const line = `${c.sources} source${c.sources === 1 ? '' : 's'} checked · ${c.findings} finding${c.findings === 1 ? '' : 's'} · ${c.blocksReady}/${c.blocksTotal} panels`;
  return h('aside', { class: 'rs-floating', 'aria-label': 'Research', role: 'status', 'aria-live': 'polite', 'data-card': 'ready' },
    h('header', { class: 'rs-card-head' }, h('h2', null, report.title), h('span', { class: 'rs-stage rs-stage-ready' }, 'Research ready')),
    h('p', { class: 'rs-task' }, line),
    h('div', { class: 'rs-actions' }, h('button', { type: 'button', class: 'rs-btn rs-btn-primary', 'data-act': 'present' }, 'Present'),
      h('button', { type: 'button', class: 'rs-btn', 'data-act': 'not-now' }, 'Not now'), h('button', { type: 'button', class: 'rs-btn rs-btn-quiet', 'data-act': 'dismiss-card' }, 'Dismiss')));
}

/** The host element #mock-cards holds at most one card: progress, ready, or nothing. */
export function createCards(host, report) {
  const counts = deriveCounts(report);
  let kind = 'none';
  let progress = null;
  return {
    render(next, { fading = false, t = 0 } = {}) {
      if (next !== kind) {
        kind = next;
        progress = null;
        if (next === 'progress') { progress = progressCard(report, counts); host.replaceChildren(progress.el); } else if (next === 'ready') host.replaceChildren(readyCard(report, counts));
        else host.replaceChildren();
      }
      if (progress) progress.update(t);
      if (host.firstChild) host.firstChild.dataset.fading = fading ? '1' : '0';
    },
    get kind() { return kind; },
  };
}
