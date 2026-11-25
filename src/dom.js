// The only DOM construction helper. Text-only children, allow-listed attributes, banned tags.
const SVG_NS = 'http:' + '//www.w3.org/2000/svg';
const SVG_TAGS = new Set(['svg', 'g', 'line', 'rect', 'path', 'circle', 'polyline', 'polygon', 'ellipse', 'text']);
const BANNED_TAGS = new Set(['script', 'iframe', 'a', 'object', 'embed', 'style', 'link', 'dialog', 'select', 'ul', 'ol', 'li', 'audio', 'base', 'meta', 'form']);
const HTML_ATTRS = new Set(['class', 'role', 'tabindex', 'title', 'id', 'type', 'hidden', 'disabled', 'alt', 'preload', 'playsinline', 'width', 'height']);
const SVG_ATTRS = new Set(['class', 'opacity', 'transform', 'stroke-linecap', 'stroke-linejoin', 'viewBox', 'x', 'y', 'x1', 'x2', 'y1', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'width', 'height', 'd', 'points', 'fill', 'stroke', 'stroke-width', 'preserveAspectRatio', 'text-anchor', 'role', 'focusable', 'pathLength']);
const NAMED = /^(data|aria)-[a-z][a-z0-9-]*$/;

function checkAttr(name, svg) {
  const ok = NAMED.test(name) || (svg ? SVG_ATTRS : HTML_ATTRS).has(name);
  if (!ok) throw new Error(`h(): attribute not allowed: ${name}`);
}

function append(el, kids) {
  for (const k of kids) {
    if (k === null || k === undefined || k === false) continue;
    if (Array.isArray(k)) append(el, k);
    else if (typeof k === 'string' || typeof k === 'number') el.appendChild(globalThis.document.createTextNode(String(k)));
    else if (typeof k === 'object' && k.nodeType) el.appendChild(k);
    else throw new Error('h(): unsupported child');
  }
}

export function h(tag, attrs, ...children) {
  if (BANNED_TAGS.has(tag)) throw new Error(`h(): tag not allowed: ${tag}`);
  const doc = globalThis.document;
  const svg = SVG_TAGS.has(tag);
  const el = svg ? doc.createElementNS(SVG_NS, tag) : doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v === null || v === undefined) continue;
    checkAttr(k, svg);
    el.setAttribute(k, v === true ? '' : String(v));
  }
  append(el, children);
  return el;
}

/** Replace all children of el with the given nodes/strings. */
export function fill(el, ...children) {
  el.replaceChildren();
  append(el, children);
  return el;
}
