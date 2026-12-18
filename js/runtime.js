/*
 * Tradeling Ads page runtime.
 *
 * Each page is a Claude Design file: a template ({{ }} bindings, <sc-if>, <sc-for>, style-hover/-focus/-active)
 * plus a `class Component extends DCLogic` with React-style state, refs and lifecycle. This file renders that
 * template with the page's own Component, in two places:
 *
 *   - at build time (tools/build-site.mjs, with linkedom as the DOM) to pre-render every page to static HTML,
 *     so search engines and visitors get the full content without waiting for JavaScript;
 *   - in the browser, where it adopts the pre-rendered markup (no re-render, no flash), binds event handlers
 *     and refs, runs componentDidMount and re-renders on setState by patching the DOM in place.
 *
 * Patching keeps element identity (keyed by template position) and only touches attributes and style properties
 * whose template value changed, so inline styles set by the page's effects (reveal, counters, …) survive.
 */
(function (global) {
  'use strict';

  const EXPR = /\{\{\s*([^}]+?)\s*\}\}/g;
  const ONLY_EXPR = /^\s*\{\{\s*([^}]+?)\s*\}\}\s*$/;
  const SKIP_ATTR = /^(hint-|style-(hover|focus|active)$)/;
  const PSEUDO = [['hover', ':hover'], ['focus', ':focus'], ['active', ':active']];

  function lookup(path, scope) {
    if (path === 'true') return true;
    if (path === 'false') return false;
    if (path === 'null') return null;
    if (/^-?\d+(\.\d+)?$/.test(path)) return Number(path);
    const parts = path.split('.');
    let v = scope[parts[0]];
    for (let i = 1; i < parts.length; i++) v = v == null ? undefined : v[parts[i]];
    return v;
  }
  const raw = (value, scope) => { const m = ONLY_EXPR.exec(value); return m ? lookup(m[1], scope) : value; };
  const interp = (value, scope) => value.replace(EXPR, (_, p) => { const v = lookup(p, scope); return v == null || v === false ? '' : String(v); });

  // "a:1;b:url('x;y')" → Map { a → 1, b → url('x;y') }, splitting only on top-level semicolons.
  function parseStyle(text) {
    const out = new Map();
    let depth = 0, quote = '', start = 0;
    const take = end => {
      const decl = text.slice(start, end), i = decl.indexOf(':');
      if (i > 0) out.set(decl.slice(0, i).trim().toLowerCase(), decl.slice(i + 1).trim());
      start = end + 1;
    };
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quote) { if (c === quote) quote = ''; continue; }
      if (c === '"' || c === "'") quote = c;
      else if (c === '(') depth++;
      else if (c === ')') depth--;
      else if (c === ';' && depth === 0) take(i);
    }
    take(text.length);
    return out;
  }

  // Sets only the style properties whose template value changed, like React does.
  function patchStyle(el, before, after) {
    const a = parseStyle(before || ''), b = parseStyle(after || '');
    for (const [k] of a) if (!b.has(k)) el.style.removeProperty(k);
    for (const [k, v] of b) {
      if (a.get(k) === v) continue;
      const important = /!important\s*$/.test(v);
      el.style.setProperty(k, v.replace(/\s*!important\s*$/, ''), important ? 'important' : '');
    }
  }

  // React prop name (lower-cased by the HTML parser) → DOM event.
  function eventType(name, el) {
    const t = name.slice(2);
    if (t === 'change' && (el.localName === 'input' || el.localName === 'textarea')) return 'input';
    if (t === 'doubleclick') return 'dblclick';
    return t;
  }

  /**
   * A compiled template. `doc` is the document to build nodes in (window.document, or linkedom's at build time).
   */
  function compile(doc, html) {
    const tpl = doc.createElement('template');
    tpl.innerHTML = html;
    const root = tpl.content;
    // Stable ids for template nodes: keys for patching, and class names for style-hover & co.
    const ids = new Map();
    let n = 0, css = '';
    const vars = [];
    (function walk(node) {
      for (const c of node.childNodes) {
        ids.set(c, n++);
        if (c.nodeType === 1) {
          const rules = PSEUDO.filter(([k]) => c.hasAttribute('style-' + k));
          if (rules.length) {
            const cls = 'dx' + ids.get(c);
            for (const [k, sel] of rules) {
              // Bound values ({{ x }}) become CSS variables set on the element at render time.
              const decls = c.getAttribute('style-' + k).replace(EXPR, (_, p) => {
                const name = `--${cls}-${vars.length}`;
                vars.push([c, name, p]);
                return `var(${name})`;
              }).split(';').map(s => s.trim()).filter(Boolean)
                .map(d => d.replace(/\s*!important\s*$/, '') + ' !important').join(';');
              css += `.${cls}${sel}{${decls}}\n`;
            }
          }
          walk(c);
        }
      }
    })(root);
    const pseudoVars = new Map();
    for (const [node, name, expr] of vars) {
      if (!pseudoVars.has(node)) pseudoVars.set(node, []);
      pseudoVars.get(node).push([name, expr]);
    }
    return { doc, root, ids, css, pseudoVars };
  }

  function build(t, nodes, scope, key, out) {
    for (const node of nodes) {
      const k = key + '.' + t.ids.get(node);
      if (node.nodeType === 3) {
        const text = interp(node.nodeValue, scope);
        if (text) { const tn = t.doc.createTextNode(text); tn.__k = k; out.push(tn); }
        continue;
      }
      if (node.nodeType !== 1) continue;
      const tag = node.localName;
      if (tag === 'sc-if') { if (raw(node.getAttribute('value'), scope)) build(t, node.childNodes, scope, k, out); continue; }
      if (tag === 'sc-for') {
        const list = raw(node.getAttribute('list'), scope) || [];
        const as = node.getAttribute('as') || 'item';
        list.forEach((item, i) => build(t, node.childNodes, Object.assign({}, scope, { [as]: item, $index: i }), k + ':' + i, out));
        continue;
      }
      out.push(buildElement(t, node, scope, k));
    }
    return out;
  }

  function buildElement(t, node, scope, k) {
    const el = t.doc.createElementNS(node.namespaceURI, node.localName);
    el.__k = k;
    el.__last = {};
    el.__h = {};
    const pseudo = PSEUDO.some(([p]) => node.hasAttribute('style-' + p)) ? 'dx' + t.ids.get(node) : '';
    for (const a of node.attributes) {
      if (/^on[a-z]+$/.test(a.name)) {
        const fn = raw(a.value, scope);
        if (typeof fn === 'function') el.__h[eventType(a.name, node)] = fn;
        continue;
      }
      if (a.name === 'ref') { el.__ref = raw(a.value, scope); continue; }
      if (SKIP_ATTR.test(a.name)) continue;
      let v = interp(a.value, scope);
      if (a.name === 'class' && pseudo) v = (v + ' ' + pseudo).trim();
      el.__last[a.name] = v;
      el.setAttribute(a.name, v);
    }
    if (pseudo && !node.hasAttribute('class')) { el.__last.class = pseudo; el.setAttribute('class', pseudo); }
    const pv = t.pseudoVars.get(node);
    if (pv) {
      const extra = pv.map(([name, expr]) => { const v = lookup(expr, scope); return `${name}:${v == null ? '' : v}`; }).join(';');
      const style = el.__last.style ? el.__last.style.replace(/;\s*$/, '') + ';' + extra : extra;
      el.__last.style = style;
      el.setAttribute('style', style);
    }
    for (const c of build(t, node.childNodes, scope, k, [])) el.appendChild(c);
    if (el.localName === 'select' && 'value' in el.__last) selectValue(el, el.__last.value);
    return el;
  }

  function selectValue(el, v) {
    for (const o of el.querySelectorAll('option')) {
      if (o.getAttribute('value') === v) o.setAttribute('selected', ''); else o.removeAttribute('selected');
    }
    if ('selectedIndex' in el) el.value = v;
  }

  // One real listener per element and event type; it calls whichever handler the latest render bound.
  function listen(el, type) {
    el.__on = el.__on || {};
    if (el.__on[type]) return;
    el.__on[type] = true;
    el.addEventListener(type, e => { const h = el.__h && el.__h[type]; if (h) h(e); }, type === 'scroll' || type === 'touchstart' ? { passive: true } : undefined);
  }

  function bind(el, from) {
    el.__h = from.__h;
    for (const type of Object.keys(from.__h)) listen(el, type);
    if (from.__ref) { el.__ref = from.__ref; from.__ref.current = el; }
  }

  // Takes over a pre-rendered element: same attributes, so nothing is written.
  function adopt(old, next) {
    old.__k = next.__k;
    if (next.nodeType !== 1) return;
    old.__last = next.__last;
    bind(old, next);
    for (const [k, v] of Object.entries(next.__last)) if (old.getAttribute(k) !== v) setAttr(old, k, v, null);
  }

  function setAttr(el, k, v, before) {
    if (k === 'style' && before != null) patchStyle(el, before, v);
    else el.setAttribute(k, v);
    if (k === 'value' && el.localName === 'select') selectValue(el, v);
  }

  function patch(old, next) {
    const last = old.__last || {};
    for (const [k, v] of Object.entries(next.__last)) if (last[k] !== v) setAttr(old, k, v, last[k]);
    for (const k of Object.keys(last)) if (!(k in next.__last)) old.removeAttribute(k);
    old.__last = next.__last;
    bind(old, next);
    patchChildren(old, [...next.childNodes], false);
  }

  const sameKind = (a, b) => a.nodeType === b.nodeType && (a.nodeType !== 1 || a.localName === b.localName);

  function patchChildren(parent, next, hydrate) {
    if (hydrate) {
      // First render over the pre-rendered markup: match by position.
      const prev = [...parent.childNodes].filter(c => c.nodeType === 1 || c.nodeType === 3);
      next.forEach((n, i) => {
        const o = prev[i];
        // A node the pre-rendered markup lacks (or has as a different kind) goes in fresh, with its listeners.
        if (!o || !sameKind(o, n)) {
          if (n.nodeType === 1) bindTree(n);
          if (o) parent.replaceChild(n, o); else parent.appendChild(n);
        }
        else if (n.nodeType === 3) { if (o.nodeValue !== n.nodeValue) o.nodeValue = n.nodeValue; o.__k = n.__k; }
        else { adopt(o, n); patchChildren(o, [...n.childNodes], true); }
      });
      for (let i = next.length; i < prev.length; i++) prev[i].remove();
      return;
    }
    const byKey = new Map();
    for (const c of parent.childNodes) if (c.__k != null) byKey.set(c.__k, c);
    next.forEach((n, i) => {
      let o = byKey.get(n.__k);
      if (o && sameKind(o, n)) {
        byKey.delete(n.__k);
        if (n.nodeType === 3) { if (o.nodeValue !== n.nodeValue) o.nodeValue = n.nodeValue; }
        else patch(o, n);
      } else {
        o = n;
        if (n.nodeType === 1) bindTree(n);
      }
      const at = parent.childNodes[i];
      if (at !== o) parent.insertBefore(o, at || null);
    });
    while (parent.childNodes.length > next.length) parent.lastChild.remove();
  }

  // Freshly built subtree going into the page: attach its listeners and refs.
  function bindTree(el) {
    bind(el, el);
    for (const c of el.childNodes) if (c.nodeType === 1) bindTree(c);
  }

  // ---------------------------------------------------------------------------------------------------------
  // DCLogic: the React-like base class the design's Component extends.
  // ---------------------------------------------------------------------------------------------------------

  class DCLogic {
    constructor(props) {
      this.props = props || {};
      this.state = {};
    }
    setState(update, done) {
      const patchObj = typeof update === 'function' ? update(this.state, this.props) : update;
      if (patchObj != null) {
        this.state = Object.assign({}, this.state, patchObj);
        if (this.__schedule) this.__schedule();
      }
      if (done) Promise.resolve().then(done);
    }
    forceUpdate() { if (this.__schedule) this.__schedule(); }
  }
  const React = { createRef: () => ({ current: null }) };

  /** Renders the page once to an HTML string (build time). */
  function renderToString(doc, page, hooks) {
    const t = compile(doc, page.template);
    const Component = page.define(DCLogic, React);
    if (hooks && hooks.extend) hooks.extend(Component);
    const inst = new Component(page.props);
    if (!inst.state) inst.state = {};
    const host = doc.createElement('div');
    for (const node of build(t, t.root.childNodes, inst.renderVals(), '', [])) host.appendChild(node);
    return { html: host.innerHTML, css: t.css };
  }

  /** Hydrates the pre-rendered page in `root` and keeps it in sync with the Component's state (browser). */
  function mount(root, page, hooks) {
    const t = compile(document, page.template);
    if (!document.getElementById('dc-pseudo')) {
      const s = document.createElement('style');
      s.id = 'dc-pseudo';
      s.textContent = t.css;
      document.head.appendChild(s);
    }
    const Component = page.define(DCLogic, React);
    if (hooks && hooks.extend) hooks.extend(Component);
    const inst = new Component(page.props);
    if (!inst.state) inst.state = {};
    let queued = false, mounted = false;
    const render = hydrate => patchChildren(root, build(t, t.root.childNodes, inst.renderVals(), '', []), hydrate);
    inst.__schedule = () => {
      if (queued || !mounted) return;
      queued = true;
      Promise.resolve().then(() => { queued = false; render(false); });
    };
    render(true);
    mounted = true;
    if (inst.componentDidMount) inst.componentDidMount();
    addEventListener('pagehide', () => { if (inst.componentWillUnmount) inst.componentWillUnmount(); });
    return inst;
  }

  const api = { DCLogic, React, compile, build, renderToString, mount, parseStyle };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else global.DCRuntime = api;
})(typeof window !== 'undefined' ? window : globalThis);
