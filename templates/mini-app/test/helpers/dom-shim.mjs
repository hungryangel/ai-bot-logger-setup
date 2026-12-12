// SPDX-License-Identifier: MIT
// 경량 DOM 대역 — 화면 스크립트(<script id="bot-monitor-ui">)를 Node에서 '실제로 실행'하기 위한 최소 구현.
// 외부 의존 0 (jsdom 없음). 화면이 쓰는 만큼만 만든다: 요소·텍스트·클래스·속성·이벤트·저장소.
//
// 왜 필요한가: 모델 함수만 부르는 시험은 통과했는데 화면에서 결함이 나왔다(2026-12-12 Claude 22 · Codex 21).
// 화면이 스스로 만든 노드의 글자를 읽어야 '기록 도착 2/6' 같은 값이 진짜 화면에 있는지 확인할 수 있다.

const TEXT_NODE = 3;
const ELEMENT_NODE = 1;

class TextNode {
  constructor(data) {
    this.nodeType = TEXT_NODE;
    this.data = String(data);
    this.parentNode = null;
  }
  get textContent() { return this.data; }
  set textContent(v) { this.data = String(v); }
  get firstChild() { return null; }
}

function classTokens(value) {
  return String(value || '').split(/\s+/).filter(Boolean);
}

class ElementNode {
  constructor(doc, tag, ns) {
    this.ownerDocument = doc;
    this.nodeType = ELEMENT_NODE;
    this.tagName = String(tag).toUpperCase();
    this.namespaceURI = ns || null;
    this.childNodes = [];
    this.parentNode = null;
    this.attributes = new Map();
    this.listeners = new Map();
    // 실제 DOM처럼 값이 있는 프로퍼티 — 화면이 읽고 쓴다.
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.value = '';
    this.style = {};
  }

  get id() { return this.attributes.get('id') || ''; }
  set id(v) { this.attributes.set('id', String(v)); }

  get className() { return this.attributes.get('class') || ''; }
  set className(v) { this.attributes.set('class', String(v)); }

  get classList() {
    const self = this;
    const has = (c) => classTokens(self.className).includes(c);
    const write = (list) => { self.className = list.join(' '); };
    return {
      add(...names) { const list = classTokens(self.className); names.forEach((n) => { if (!list.includes(n)) list.push(n); }); write(list); },
      remove(...names) { write(classTokens(self.className).filter((c) => !names.includes(c))); },
      contains(name) { return has(name); },
      toggle(name, force) {
        const on = force === undefined ? !has(name) : !!force;
        if (on) this.add(name); else this.remove(name);
        return on;
      },
    };
  }

  get firstChild() { return this.childNodes[0] || null; }
  get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; }
  get children() { return this.childNodes.filter((n) => n.nodeType === ELEMENT_NODE); }
  get parentElement() { return this.parentNode && this.parentNode.nodeType === ELEMENT_NODE ? this.parentNode : null; }

  get textContent() { return this.childNodes.map((n) => n.textContent).join(''); }
  set textContent(v) {
    this.childNodes.forEach((n) => { n.parentNode = null; });
    this.childNodes = [];
    const text = v === null || v === undefined ? '' : String(v);
    if (text !== '') this.appendChild(new TextNode(text));
  }

  setAttribute(name, value) { this.attributes.set(String(name), String(value)); }
  getAttribute(name) {
    const key = String(name);
    return this.attributes.has(key) ? this.attributes.get(key) : null;
  }
  hasAttribute(name) { return this.attributes.has(String(name)); }
  removeAttribute(name) { this.attributes.delete(String(name)); }

  appendChild(child) {
    if (!child) return child;
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  append(...nodes) { nodes.forEach((n) => this.appendChild(n)); }
  insertBefore(child, ref) {
    if (!ref) return this.appendChild(child);
    const i = this.childNodes.indexOf(ref);
    if (i < 0) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.splice(i, 0, child);
    return child;
  }
  removeChild(child) {
    const i = this.childNodes.indexOf(child);
    if (i >= 0) { this.childNodes.splice(i, 1); child.parentNode = null; }
    return child;
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const list = this.listeners.get(type) || [];
    const i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  }
  dispatchEvent(event) {
    const ev = Object.assign({
      type: 'event', target: this, currentTarget: this,
      defaultPrevented: false,
      preventDefault() { ev.defaultPrevented = true; },
      stopPropagation() { ev._stopped = true; },
    }, event || {});
    let node = this;
    while (node) {
      (node.listeners.get(ev.type) || []).slice().forEach((fn) => fn.call(node, ev));
      if (ev._stopped) break;
      node = node.parentNode;
    }
    return !ev.defaultPrevented;
  }
  click() { return this.dispatchEvent({ type: 'click' }); }
  focus() { this.ownerDocument.activeElement = this; }
  blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null; }
  scrollIntoView() {}
  select() {}

  querySelectorAll(selector) { return querySelectorAll(this, selector); }
  querySelector(selector) { return querySelectorAll(this, selector)[0] || null; }
}

/** 간단한 선택자만 지원한다 — '#id'·'tag'·'.cls'·'tag.cls'·'[attr]'·'[attr="v"]'. */
function matchSelector(node, selector) {
  const sel = String(selector).trim();
  if (!sel || node.nodeType !== ELEMENT_NODE) return false;
  if (sel.startsWith('#')) return node.id === sel.slice(1);
  if (sel.startsWith('[')) {
    const m = /^\[([\w:-]+)(?:=(?:"([^"]*)"|'([^']*)'))?\]$/.exec(sel);
    if (!m) return false;
    if (!node.hasAttribute(m[1])) return false;
    const want = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : undefined);
    return want === undefined || node.getAttribute(m[1]) === want;
  }
  const m = /^([a-zA-Z][\w-]*)?(?:\.([\w-]+))?$/.exec(sel);
  if (!m) return false;
  if (m[1] && node.tagName !== m[1].toUpperCase()) return false;
  if (m[2] && !classTokens(node.className).includes(m[2])) return false;
  return true;
}

function querySelectorAll(root, selector) {
  const selectors = String(selector).split(',').map((s) => s.trim()).filter(Boolean);
  const seen = new Set();
  const out = [];
  const walk = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType !== ELEMENT_NODE) continue;
      if (!seen.has(child) && selectors.some((one) => matchSelector(child, one))) {
        seen.add(child);
        out.push(child);
      }
      walk(child);
    }
  };
  walk(root);
  return out;
}

class StorageShim {
  constructor() { this.map = new Map(); }
  getItem(key) { const k = String(key); return this.map.has(k) ? this.map.get(k) : null; }
  setItem(key, value) { this.map.set(String(key), String(value)); }
  removeItem(key) { this.map.delete(String(key)); }
  clear() { this.map.clear(); }
  key(i) { return Array.from(this.map.keys())[i] ?? null; }
  get length() { return this.map.size; }
}

class DocumentShim {
  constructor() {
    this.byId = new Map();
    this.documentElement = new ElementNode(this, 'html');
    this.documentElement.ownerDocument = this;
    this.body = new ElementNode(this, 'body');
    this.documentElement.appendChild(this.body);
    this.activeElement = null;
    this._all = [];
    this.listeners = new Map();
    this.visibilityState = 'visible';
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const list = this.listeners.get(type) || [];
    const i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  }
  dispatchEvent(event) {
    const type = (event && event.type) || 'event';
    (this.listeners.get(type) || []).slice().forEach((fn) => fn(event || { type }));
    return true;
  }
  createElement(tag) { const n = new ElementNode(this, tag); this._all.push(n); return n; }
  createElementNS(ns, tag) { const n = new ElementNode(this, tag, ns); this._all.push(n); return n; }
  createTextNode(text) { return new TextNode(text); }
  /** 화면이 찾는 id는 미리 만들어 둔다 — 실제 HTML에는 그 id의 요소가 이미 있다. */
  getElementById(id) {
    const key = String(id);
    if (!this.byId.has(key)) {
      const n = this.createElement('div');
      n.id = key;
      this.byId.set(key, n);
      this.body.appendChild(n);
    }
    return this.byId.get(key);
  }
  querySelectorAll(selector) { return querySelectorAll(this.documentElement, selector); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

/**
 * 화면 하나를 돌릴 수 있는 샌드박스 글로벌을 만든다.
 * @param {{fetch?: Function, hash?: string, lang?: string, crypto?: Crypto}} opts
 */
export function createDom(opts = {}) {
  const document = new DocumentShim();
  const sessionStorage = new StorageShim();
  const localStorage = new StorageShim();
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
    TextEncoder,
    TextDecoder,
    AbortController,
    document,
    navigator: { language: opts.lang === 'ko' ? 'ko-KR' : 'en-US', clipboard: { writeText: async () => {} } },
    location: { hash: opts.hash || '', pathname: '/', search: '', href: 'https://screen.test/' },
    history: { replaceState() {}, pushState() {} },
    sessionStorage,
    localStorage,
    fetch: opts.fetch || (async () => { throw new Error('no fetch in test'); }),
  };
  if (opts.crypto) sandbox.crypto = opts.crypto;
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  return { document, sandbox, sessionStorage, localStorage };
}

/** 노드 아래 글자를 전부 이어 붙인다(사람이 읽는 순서). */
export function textOf(node) {
  if (!node) return '';
  return node.textContent.replace(/\s+/g, ' ').trim();
}

/** 요소 하나에 이벤트를 보낸다(화면의 클릭 처리기를 실제로 부른다). */
export function fire(node, type = 'click') {
  return node.dispatchEvent({ type });
}

export { ElementNode, TextNode, DocumentShim, StorageShim };
