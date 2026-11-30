// src/graph.js — 元素 → 特性 → 主体 graph for 一笔成技.
//
// GraphModel: nodes + connections + wiring rules
//   element → trait   style that trait (one element per trait)
//   element → body    试色: recolour the whole attack (one tint)
//   trait   → body    add the trait (many, in connection order)
//   element → element is not a wire: the app turns it into 炼成 (fusion).
// GraphView: glowing SVG bezier wires and pointer wiring (mouse / pen / touch):
//   drag from a card or its port and drop on a target · tap source then tap target
//   · drag out of an input port to pick a wire up · click a wire to cut it.

const SVG_NS = 'http://www.w3.org/2000/svg';

export class GraphModel {
  constructor(bodyId = 'body') {
    this.bodyId = bodyId;
    this.nodes = new Map([[bodyId, { id: bodyId, kind: 'body' }]]);
    this.connections = [];
    this.listeners = new Set();
  }

  onChange(fn) {
    this.listeners.add(fn);
  }
  _emit(ev) {
    for (const fn of this.listeners) fn(ev);
  }

  resolve(id) {
    if (id === 'node-body') return this.bodyId;
    if (typeof id === 'string' && id.startsWith('node-') && this.nodes.has(id.slice(5))) return id.slice(5);
    return id;
  }
  kindOf(id) {
    return this.nodes.get(this.resolve(id))?.kind ?? null;
  }
  has(id) {
    return this.nodes.has(this.resolve(id));
  }

  addNode(node) {
    this.nodes.set(node.id, node);
    this._emit({ type: 'nodes' });
  }
  removeNode(id) {
    id = this.resolve(id);
    if (!this.nodes.has(id) || id === this.bodyId) return;
    this.connections = this.connections.filter((c) => c.from !== id && c.to !== id);
    this.nodes.delete(id);
    this._emit({ type: 'disconnect' });
  }

  check(fromId, toId) {
    const from = this.nodes.get(this.resolve(fromId));
    const to = this.nodes.get(this.resolve(toId));
    if (!from || !to) return '节点不存在';
    if (from === to) return '不能连接到自身';
    if (from.kind === 'element' && (to.kind === 'trait' || to.kind === 'body')) return null;
    if (from.kind === 'trait' && to.kind === 'body') return null;
    if (from.kind === 'element' && to.kind === 'element') return null; // fusion (handled by the app)
    if (from.kind === 'trait' && to.kind === 'trait') return '特性只能接入主体';
    if (from.kind === 'body') return '主体是终点，请从元素或特性拖出';
    return '这两个节点不能连接';
  }

  isConnected(f, t) {
    f = this.resolve(f);
    t = this.resolve(t);
    return this.connections.some((c) => c.from === f && c.to === t);
  }

  connect(fromId, toId) {
    const from = this.resolve(fromId);
    const to = this.resolve(toId);
    const reason = this.check(from, to);
    if (reason) return { ok: false, reason };
    if (this.kindOf(from) === 'element' && this.kindOf(to) === 'element') return { ok: false, reason: '元素互拖请用炼成' };
    if (this.isConnected(from, to)) return { ok: true, already: true, from, to };
    if (this.kindOf(from) === 'element') {
      // one element per trait, one tint on the body
      this.connections = this.connections.filter((c) => !(c.to === to && this.kindOf(c.from) === 'element'));
    }
    this.connections.push({ from, to });
    this._emit({ type: 'connect', from, to });
    return { ok: true, from, to };
  }

  disconnect(fromId, toId) {
    const from = this.resolve(fromId);
    const to = toId == null ? null : this.resolve(toId);
    const before = this.connections.length;
    this.connections = this.connections.filter((c) => (to == null ? c.from !== from && c.to !== from : !(c.from === from && c.to === to)));
    const removed = before - this.connections.length;
    if (removed) this._emit({ type: 'disconnect', from, to });
    return { ok: removed > 0, removed };
  }

  clear() {
    if (!this.connections.length) return;
    this.connections = [];
    this._emit({ type: 'disconnect' });
  }

  /** Replace all connections at once (share import) with one change event. */
  setConnections(list) {
    this.connections = list.filter((c) => this.has(c.from) && this.has(c.to)).map((c) => ({ from: c.from, to: c.to }));
    this._emit({ type: 'reset' });
  }

  elementOf(nodeId) {
    const c = this.connections.find((c) => c.to === nodeId && this.kindOf(c.from) === 'element');
    return c ? c.from : null;
  }
  tint() {
    return this.elementOf(this.bodyId);
  }
  bodyTraits() {
    return this.connections.filter((c) => c.to === this.bodyId && this.kindOf(c.from) === 'trait').map((c) => c.from);
  }

  toJSON() {
    return {
      nodes: [...this.nodes.values()].map(({ id, kind }) => ({ id, kind })),
      connections: this.connections.map((c) => ({ ...c })),
      tint: this.tint(),
      bodyTraits: this.bodyTraits().map((id) => ({ id, element: this.elementOf(id) }))
    };
  }
}

function svg(tag, attrs = {}) {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
}

export class GraphView {
  /**
   * @param {HTMLElement} root
   * @param {GraphModel} model
   * @param {{ bodyNode: HTMLElement, drop: (from:string,to:string)=>void, onReject?: (r:string)=>void,
   *           onCut?: ()=>void, wireColor: (c:{from,to})=>string, nodeColor: (id:string)=>string }} opts
   */
  constructor(root, model, opts) {
    this.root = root;
    this.model = model;
    this.opts = opts;
    this.nodeEls = new Map([[model.bodyId, opts.bodyNode]]);
    opts.bodyNode.dataset.node = model.bodyId;
    opts.bodyNode.dataset.kind = 'body';

    this.svg = svg('svg', { class: 'wires', 'aria-hidden': 'true' });
    this.wireLayer = svg('g');
    this.dragPath = svg('path', { class: 'wire-drag' });
    this.svg.append(this.wireLayer, this.dragPath);
    root.prepend(this.svg);
    this.wireEls = new Map();
    this.drag = null;
    this.armed = null;

    root.addEventListener('pointerdown', (e) => this._down(e));
    root.addEventListener('pointermove', (e) => this._move(e));
    root.addEventListener('pointerup', (e) => this._up(e));
    root.addEventListener('pointercancel', () => this._clearDrag());
    root.addEventListener('lostpointercapture', () => this.drag && this._clearDrag());
    document.addEventListener('keydown', (e) => e.key === 'Escape' && (this._clearDrag(), this._disarm()));
    model.onChange(() => this.sync());
  }

  register(id, card) {
    card.dataset.node = id;
    this.nodeEls.set(id, card);
  }
  unregister(id) {
    this.nodeEls.get(id)?.remove();
    this.nodeEls.delete(id);
  }

  sync() {
    const m = this.model;
    for (const [id, card] of this.nodeEls) {
      const outs = m.connections.some((c) => c.from === id);
      const ins = m.connections.some((c) => c.to === id);
      card.classList.toggle('is-linked', outs);
      card.classList.toggle('has-input', ins);
      card.querySelector(':scope > .port-out')?.classList.toggle('is-connected', outs);
      card.querySelector(':scope > .port-in')?.classList.toggle('is-connected', ins);
    }
    this.drawWires();
  }

  /* ------------------------------------------------------------- wires */

  _portCenter(id, dir) {
    const card = this.nodeEls.get(id);
    if (!card || !card.isConnected) return null;
    const port = card.querySelector(dir === 'out' ? ':scope > .port-out' : ':scope > .port-in');
    const r = (port ?? card).getBoundingClientRect();
    const g = this.root.getBoundingClientRect();
    let y = r.top + r.height / 2;
    // keep wires attached to the visible part of a scrolled column
    const scroller = card.closest('.col-scroll');
    if (scroller) {
      const s = scroller.getBoundingClientRect();
      y = Math.min(s.bottom - 6, Math.max(s.top + 6, y));
    }
    return { x: r.left + r.width / 2 - g.left, y: y - g.top };
  }

  static bezier(a, b) {
    const dx = Math.max(40, Math.abs(b.x - a.x) * 0.5);
    return `M${a.x.toFixed(1)},${a.y.toFixed(1)} C${(a.x + dx).toFixed(1)},${a.y.toFixed(1)} ${(b.x - dx).toFixed(1)},${b.y.toFixed(1)} ${b.x.toFixed(1)},${b.y.toFixed(1)}`;
  }

  drawWires() {
    const r = this.root.getBoundingClientRect();
    this.svg.setAttribute('viewBox', `0 0 ${r.width.toFixed(0)} ${r.height.toFixed(0)}`);
    const live = new Set();
    for (const c of this.model.connections) {
      const key = `${c.from}->${c.to}`;
      const a = this._portCenter(c.from, 'out');
      const b = this._portCenter(c.to, 'in');
      if (!a || !b) continue;
      live.add(key);
      let w = this.wireEls.get(key);
      if (!w) {
        const g = svg('g', { class: 'wire', 'data-from': c.from, 'data-to': c.to });
        const paths = ['wire-glow', 'wire-core', 'wire-flow', 'wire-hit'].map((cls) => svg('path', { class: cls }));
        const title = svg('title');
        title.textContent = '点击断开连线';
        paths[3].append(title);
        paths[3].addEventListener('click', (e) => {
          e.stopPropagation();
          this.model.disconnect(c.from, c.to);
          this.opts.onCut?.();
        });
        g.append(...paths);
        this.wireLayer.append(g);
        w = { g, paths, d: '' };
        this.wireEls.set(key, w);
      }
      const d = GraphView.bezier(a, b);
      if (d !== w.d) {
        w.d = d;
        for (const p of w.paths) p.setAttribute('d', d);
      }
      w.g.style.setProperty('--wc', this.opts.wireColor(c));
      w.g.classList.toggle('is-tint', c.to === this.model.bodyId && this.model.kindOf(c.from) === 'element');
    }
    for (const [key, w] of this.wireEls) {
      if (!live.has(key)) {
        w.g.remove();
        this.wireEls.delete(key);
      }
    }
    if (this.drag?.moved) {
      const a = this._portCenter(this.drag.from, 'out');
      if (a) this.dragPath.setAttribute('d', GraphView.bezier(a, { x: this.drag.x, y: this.drag.y }));
    }
  }

  /* ----------------------------------------------------- pointer wiring */

  _nodeAt(x, y) {
    const hit = document.elementFromPoint(x, y);
    const card = hit?.closest?.('[data-node]');
    return card && this.root.contains(card) ? card.dataset.node : null;
  }

  _local(e) {
    const g = this.root.getBoundingClientRect();
    return { x: e.clientX - g.left, y: e.clientY - g.top };
  }

  _down(e) {
    if (e.button !== undefined && e.button !== 0) return;
    if (e.target.closest('button, a, input, select, textarea, label, .no-drag')) return;
    const card = e.target.closest('[data-node]');
    if (!card) return this._disarm();
    const id = card.dataset.node;
    const kind = this.model.kindOf(id);

    if (this.armed && this.armed !== id && !this.model.check(this.armed, id)) {
      e.preventDefault();
      const from = this.armed;
      this._disarm();
      this.opts.drop(from, id);
      return;
    }
    if (kind === 'body' && !e.target.closest('.port-in')) {
      if (this.armed) this._disarm();
      return; // the pad owns pointer input on the body
    }

    const port = e.target.closest('.port');
    let from = null;
    let pickedUp = false;
    if (port?.dataset.dir === 'in') {
      const last = [...this.model.connections].reverse().find((c) => c.to === id);
      if (last) {
        this.model.disconnect(last.from, last.to);
        from = last.from;
        pickedUp = true;
      }
    } else if (kind === 'element' || kind === 'trait') {
      from = id;
    }
    if (!from) return;

    e.preventDefault();
    try {
      this.root.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic */
    }
    const p = this._local(e);
    this.drag = { from, pointerId: e.pointerId, x: p.x, y: p.y, sx: e.clientX, sy: e.clientY, moved: false, pickedUp };
    this.nodeEls.get(from)?.classList.add('is-source');
  }

  _move(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    const p = this._local(e);
    d.x = p.x;
    d.y = p.y;
    if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 6) {
      d.moved = true;
      this.root.classList.add('is-wiring');
      this._markTargets(d.from);
      this.dragPath.style.setProperty('--wc', this.opts.nodeColor(d.from));
      this._disarm();
    }
    if (d.moved) {
      const over = this._nodeAt(e.clientX, e.clientY);
      for (const [id, card] of this.nodeEls) card.classList.toggle('drop-hover', id === over && id !== d.from && !this.model.check(d.from, id));
      this.drawWires();
    }
  }

  _up(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    const target = this._nodeAt(e.clientX, e.clientY);
    this._clearDrag();
    if (d.moved) {
      if (target && target !== d.from) {
        const reason = this.model.check(d.from, target);
        if (reason) this.opts.onReject?.(reason);
        else this.opts.drop(d.from, target);
      } else if (d.pickedUp) this.opts.onCut?.();
      return;
    }
    if (this.armed === d.from) this._disarm();
    else this._arm(d.from);
  }

  _clearDrag() {
    if (this.drag) this.nodeEls.get(this.drag.from)?.classList.remove('is-source');
    this.drag = null;
    this.dragPath.setAttribute('d', '');
    this.root.classList.remove('is-wiring');
    for (const card of this.nodeEls.values()) card.classList.remove('drop-ok', 'drop-hover');
  }

  _markTargets(from) {
    for (const [id, card] of this.nodeEls) card.classList.toggle('drop-ok', id !== from && !this.model.check(from, id));
  }

  _arm(id) {
    this._disarm();
    this.armed = id;
    this.nodeEls.get(id)?.classList.add('is-armed');
    this._markTargets(id);
    this.root.classList.add('is-armed');
  }

  _disarm() {
    if (this.armed) this.nodeEls.get(this.armed)?.classList.remove('is-armed');
    this.armed = null;
    this.root.classList.remove('is-armed');
    if (!this.drag) for (const card of this.nodeEls.values()) card.classList.remove('drop-ok');
  }
}
