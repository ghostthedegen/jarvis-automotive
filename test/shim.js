// A minimal DOM shim: enough for h() and the policy of "text nodes only".
class Node_ { constructor() { this.children = []; this.attrs = {}; this.dataset = {}; this.nodeType = 1; this.style = { setProperty() {} }; } appendChild(c) { this.children.push(c); return c; }
  getBoundingClientRect() { return { width: 600, height: 400 }; }
  setAttribute(k, v) { this.attrs[k] = v; } replaceChildren(...kids) { this.children = []; kids.flat().filter(Boolean).forEach((k) => this.appendChild(k)); } }
export function installDom() {
  globalThis.document = {
    createElement: (tag) => Object.assign(new Node_(), { tag, ns: null }),
    createElementNS: (ns, tag) => Object.assign(new Node_(), { tag, ns }),
    createTextNode: (text) => ({ nodeType: 3, text }),
  };
}
export function walk(node, fn) { fn(node); for (const c of node.children || []) walk(c, fn); }
