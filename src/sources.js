// The sources drawer, docked inside the overlay frame. Source URLs are never links: only the host is shown, as text.
import { h } from './dom.js';
import { clampText, setVar } from './ui/kit.js';
import { paginate } from './model.js';

const TIER_LABEL = { primary: ['PRIMARY', '◆'], authoritative: ['AUTHORITATIVE', '▲'], secondary: ['SECONDARY', '●'], unclassified: ['UNCLASSIFIED', '○'] };

export function SourceCard(s, ix, n) {
  const [label, glyph] = TIER_LABEL[s.tier] || TIER_LABEL.unclassified;
  const cites = ix.cited.get(s.id) || 0;
  return h('article', { class: 'scard', role: 'listitem', 'data-sid': s.id, 'data-tier': s.tier },
    h('div', { class: 'sc-top mono' }, h('span', { class: 'tier' }, h('i', { class: 'glyph', 'aria-hidden': 'true' }, glyph), ` ${label}`), h('span', { class: 'dim' }, String(n).padStart(3, '0'))),
    clampText('p', 'copy s-title', s.title),
    clampText('p', 'mono s-meta dim', `${s.host} · ${s.pageAge || 'age unknown'} · cited by ${cites} ${cites === 1 ? 'claim' : 'claims'}`, 1));
}

/** The drawer's children for one page of sources. */
export function SourcesDrawer(report, ix, { size, page }) {
  const pg = paginate(report.sources, size, page);
  const list = h('div', { class: 'slist', role: 'list' }, pg.items.map((s, i) => SourceCard(s, ix, pg.start + i + 1)));
  setVar(list, '--rows', size);
  const nav = (to, glyph, name, off) => h('button', { type: 'button', class: 'pgbtn', 'data-act': 'dpage', 'data-to': to, 'aria-label': name, disabled: off }, glyph);
  const range = pg.total ? `${pg.start + 1}–${pg.end} / ${pg.total}` : '0 / 0';
  const body = pg.total ? list : h('div', { class: 'unavail' }, h('span', { class: 'disp big' }, 'NO SOURCES'), h('span', { class: 'mono dim' }, 'THIS REPORT CITES NOTHING YET'));
  const pager = pg.pages > 1
    ? h('div', { class: 'pager mono' }, nav(1, '«', 'First page', pg.page === 1), nav(pg.page - 1, '‹', 'Previous page', pg.page === 1), h('span', { class: 'dim' }, range),
      nav(pg.page + 1, '›', 'Next page', pg.page === pg.pages), nav(pg.pages, '»', 'Last page', pg.page === pg.pages))
    : h('div', { class: 'pager mono dim' }, h('span', null, range));
  return { page: pg.page, nodes: [
    h('header', { class: 'dr-head mono' }, h('span', { id: 'ro-dh', class: 'dr-title', tabindex: -1 }, `SOURCES // ${report.sources.length}`),
      h('button', { type: 'button', class: 'ibtn', 'data-act': 'drawer-close', 'aria-label': 'Close sources' }, 'CLOSE')),
    h('div', { class: 'dr-body' }, body), pager] };
}
