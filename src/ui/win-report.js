// Report window: hero image, title, subtitle, meta. Full mode adds the headline numbers.
import { h } from '../dom.js';
import { localSrc } from '../assets.js';
import { clampText, stat } from './kit.js';

export const placeholder = (label) => h('div', { class: 'ph', role: 'img', 'aria-label': label }, h('span', { class: 'mono dim' }, 'NO PREVIEW'));

export function heroImage(assetId, alt) {
  const img = h('img', { class: 'hero-img', alt: alt || '', width: 640, height: 373 });
  return localSrc(img, assetId) ? img : placeholder(alt || 'No preview');
}

export function renderReport(ctx) {
  const { report, counts } = ctx.model;
  const hero = report.media && report.media.hero ? heroImage(report.media.hero.assetId, report.media.hero.alt) : placeholder('No preview');
  const full = ctx.mode === 'full';
  return [
    h('div', { class: 'rp-hero' }, hero),
    h('div', { class: 'rp-text' },
      clampText('h3', 'disp rp-title', report.title, full ? 3 : 2),
      clampText('p', 'copy rp-sub', report.topic, full ? 3 : 2),
      full ? h('div', { class: 'stats' }, stat(counts.sources, 'SOURCES CITED'), stat(counts.claims, 'CLAIMS'), stat(counts.findings, 'FINDINGS'), stat(counts.conflicts, 'CONFLICTS')) : null,
      h('p', { class: 'mono dim rp-meta' }, `Research Report · ${report.readMinutes} min read`)),
  ];
}
