// Conflicts and uncertainty: the report's own conflict notes, plus its limitations. Text only.
import { h } from '../dom.js';
import { paginate, texts } from '../model.js';
import { clampText, pager } from './kit.js';

export function conflictItems(model) {
  const { report, plan } = model;
  const lim = plan.conflict && plan.conflict.block ? plan.conflict.block.items.map((i) => ({ head: 'Limitation', note: i.text })) : [];
  return [...report.conflicts.map((k) => ({ head: k.subject, note: k.note, status: k.resolution })), ...lim];
}

export function renderConflicts(ctx) {
  const list = conflictItems(ctx.model);
  const full = ctx.mode === 'full';
  if (!list.length) return [h('div', { class: 'unavail' }, h('span', { class: 'disp big' }, 'NO CONFLICTS'), h('span', { class: 'mono dim' }, 'THE SOURCES AGREE'))];
  const size = Math.max(1, Math.min(full ? 5 : 2, Math.floor((ctx.bodyH - 2 * ctx.pad - 30) / (full ? 60 : 62))));
  const pg = paginate(list, size, ctx.page);
  ctx.pages = pg.pages;
  const rows = pg.items.map((k) => h('div', { class: 'cf', role: 'group' }, h('span', { class: 'chip amber mono' }, `! ${k.head}`), clampText('p', 'copy cf-n', k.note || '', full ? 3 : 2)));
  return [h('div', { class: 'cfs' }, rows), pager('conflicts', pg)];
}
