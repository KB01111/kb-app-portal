// Integration Beam — vanilla port of AffectUI's integration-beam
// (https://www.affectui.com/r/integration-beam.json), adapted to live Helios services.
// Center hub = the portal; every spoke is a discovered service/app. Status drives
// dimming, dashed offline beams and pulse flow; tiles are links to the real apps.

const TRAVEL = 1500;
const STAGGER = 280;
const REST = 1500;
const MORPH = 460;
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';

const easeOut = (t) => 1 - (1 - t) ** 5;
const easeInOut = (t) => -(Math.cos(Math.PI * t) - 1) / 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const STATUS_LABEL = { online: 'Online', offline: 'Offline', degraded: 'Degraded', checking: 'Checking' };

function initials(name) {
  const parts = String(name || '?').split(/[^a-z0-9]+/i).filter(Boolean);
  let s;
  if (parts.length >= 2) s = parts[0][0] + parts[1][0];
  else s = parts[0] ? parts[0].slice(0, 2) : '?';
  return s.toUpperCase().slice(0, 2);
}

const SUN_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.2" fill="currentColor"/><g stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M18.7 5.3l-2.1 2.1M7.4 16.6l-2.1 2.1"/></g></svg>`;

export function mountBeam(mount) {
  const uid = 'beam' + Math.random().toString(36).slice(2, 9);

  mount.innerHTML = `
  <div class="beam" role="group" aria-label="Service map">
    <svg class="beam__beams" aria-hidden="true">
      <defs></defs>
      <g class="beam__lines"></g>
      <g class="beam__pulses"></g>
    </svg>
    <div class="beam__scene">
      <div class="beam__group beam__group--in"></div>
      <div class="beam__center">
        <span class="beam__ring beam__ring--center"></span>
        <span class="beam__mark" aria-hidden="true">${SUN_SVG}</span>
        <span class="beam__chip" aria-hidden="true">
          <span class="beam__chip-inner">
            <span class="beam__dot" data-idle=""></span>
            <span class="beam__status">No services</span>
          </span>
        </span>
      </div>
      <div class="beam__group beam__group--out"></div>
    </div>
  </div>`;

  const root = mount.querySelector('.beam');
  const svg = root.querySelector('.beam__beams');
  const defs = svg.querySelector('defs');
  const linesG = root.querySelector('.beam__lines');
  const pulsesG = root.querySelector('.beam__pulses');
  const scene = root.querySelector('.beam__scene');
  const inGroup = root.querySelector('.beam__group--in');
  const outGroup = root.querySelector('.beam__group--out');
  const hub = root.querySelector('.beam__center');
  const centerRing = root.querySelector('.beam__ring--center');
  const dot = root.querySelector('.beam__dot');
  const statusEl = root.querySelector('.beam__status');

  const reduceMQ = window.matchMedia('(prefers-reduced-motion: reduce)');

  let ordered = [];
  let n = 0;
  let nLeft = 0;
  let sig = '';
  let focusIndex = null;

  let toolEls = [];
  let ringEls = [];
  let lineEls = [];
  let pulseEls = [];
  let gradEls = [];

  const offSet = new Set();

  // Curve morph + measurement state
  let shown = [];
  let from = [];
  let to = [];
  let morphStart = 0;
  let lastPos = null;
  let lastStack = null;
  const lengths = [];

  // Pulse scheduler state
  const pulseStart = [];
  let queue = [];
  let nextCycle = 0;
  let syncFrom = 0;
  let syncTo = 0;
  let wasSyncing = false;
  let visible = false;
  let raf = 0;

  /* ---------- geometry ---------- */

  const centerOf = (el) => ({ x: el.offsetLeft + el.offsetWidth / 2, y: el.offsetTop + el.offsetHeight / 2 });

  const curve = (a, b, stack) => {
    if (stack) {
      const my = (a.y + b.y) / 2;
      return [a.x, a.y, a.x, my, b.x, my, b.x, b.y];
    }
    const mx = (a.x + b.x) / 2;
    return [a.x, a.y, mx, a.y, mx, b.y, b.x, b.y];
  };

  function draw(curves) {
    shown = curves;
    curves.forEach((c, i) => {
      const d = `M${c[0]} ${c[1]}C${c[2]} ${c[3]} ${c[4]} ${c[5]} ${c[6]} ${c[7]}`;
      const line = lineEls[i];
      if (!line) return;
      line.setAttribute('d', d);
      pulseEls[i]?.querySelectorAll('path').forEach((p) => p.setAttribute('d', d));
      lengths[i] = line.getTotalLength();
    });
  }

  function measure() {
    if (!root || !scene || !svg || !hub) return;
    svg.setAttribute('viewBox', `0 0 ${root.clientWidth} ${root.clientHeight}`);
    let stack = '0';
    try { stack = getComputedStyle(scene).getPropertyValue('--beam-stack').trim(); } catch {}
    const isStack = stack === '1';

    const els = [...toolEls.slice(0, n), hub];
    if (els.some((el) => !el)) return;
    const pos = els.map(centerOf);
    const c = pos[n];
    const target = pos.slice(0, n).map((p, i) => (i < nLeft ? curve(p, c, isStack) : curve(c, p, isStack)));

    if (lastPos && lastStack !== null && isStack !== lastStack && !reduceMQ.matches) {
      els.forEach((el, i) => {
        const dx = lastPos[i].x - pos[i].x;
        const dy = lastPos[i].y - pos[i].y;
        if (dx || dy) el.animate(
          [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }],
          { duration: MORPH, easing: EASE },
        );
      });
      from = shown.length === n ? shown : target.map((c) => c.slice());
      to = target;
      morphStart = performance.now();
      kick();
    } else if (morphStart) {
      to = target;
    } else {
      draw(target);
    }

    lastPos = pos;
    lastStack = isStack;
  }

  /* ---------- pulses ---------- */

  function hide(i) {
    pulseStart[i] = null;
    const g = pulseEls[i];
    if (g) g.style.opacity = '0';
  }

  function ring(el) {
    el?.animate(
      [
        { opacity: 0, transform: 'scale(0.96)' },
        { opacity: 1, transform: 'scale(1)', offset: 0.3 },
        { opacity: 0, transform: 'scale(1.14)' },
      ],
      { duration: 760, easing: 'ease-out' },
    );
  }

  function planCycle(now) {
    const ins = [];
    const outs = [];
    for (let i = 0; i < nLeft; i++) if (!offSet.has(i)) ins.push(i);
    for (let i = nLeft; i < n; i++) if (!offSet.has(i)) outs.push(i);

    if (!ins.length && !outs.length) {
      nextCycle = now + REST;
      syncFrom = 0;
      syncTo = 0;
      return;
    }

    const t0 = now;
    const tOut = ins.length ? t0 + TRAVEL : t0;
    queue = [
      ...ins.map((beam, k) => ({ beam, at: t0 + k * STAGGER })),
      ...outs.map((beam, k) => ({ beam, at: tOut + k * STAGGER })),
    ];
    const end = Math.max(...queue.map((q) => q.at)) + TRAVEL;
    syncFrom = ins.length ? tOut : t0;
    syncTo = end;
    nextCycle = end + REST;
  }

  function paint(i, t) {
    const line = lineEls[i];
    const g = pulseEls[i];
    const grad = gradEls[i];
    if (!line || !g || !grad) return;
    const L = lengths[i] || 0;
    if (L <= 0) return;
    const seg = Math.min(84, L * 0.42);
    const head = easeInOut(t) * (L + seg);

    g.querySelectorAll('path').forEach((p) => {
      p.style.strokeDasharray = `${seg} ${L + seg}`;
      p.style.strokeDashoffset = `${seg - head}`;
    });

    const a = line.getPointAtLength(clamp(head - seg, 0, L));
    const b = line.getPointAtLength(clamp(head, 0, L));
    grad.setAttribute('x1', a.x);
    grad.setAttribute('y1', a.y);
    grad.setAttribute('x2', b.x === a.x && b.y === a.y ? b.x + 0.01 : b.x);
    grad.setAttribute('y2', b.y);
    g.style.opacity = '1';
  }

  function frame(now) {
    raf = 0;

    if (morphStart) {
      const t = clamp((now - morphStart) / MORPH, 0, 1);
      const e = easeOut(t);
      draw(to.map((c, i) => c.map((v, k) => (from[i]?.[k] ?? v) + (v - (from[i]?.[k] ?? v)) * e)));
      if (t >= 1) morphStart = 0;
    }

    if (visible && !reduceMQ.matches) {
      if (now >= nextCycle) planCycle(now);

      queue = queue.filter((q) => {
        if (q.at > now) return true;
        if (!offSet.has(q.beam) && pulseStart[q.beam] === null) pulseStart[q.beam] = q.at;
        return false;
      });

      for (let i = 0; i < n; i++) {
        const start = pulseStart[i];
        if (start === null || start === undefined) continue;
        if (offSet.has(i)) { hide(i); continue; }
        const t = (now - start) / TRAVEL;
        if (t >= 1) {
          hide(i);
          ring(i < nLeft ? centerRing : ringEls[i]);
        } else {
          paint(i, t);
        }
      }

      const isSyncing = now >= syncFrom && now < syncTo;
      if (isSyncing !== wasSyncing) {
        wasSyncing = isSyncing;
        hub.toggleAttribute('data-syncing', isSyncing && n - offSet.size > 0);
      }
    }

    if (morphStart || (visible && !reduceMQ.matches)) raf = requestAnimationFrame(frame);
  }

  function kick() {
    if (!raf) raf = requestAnimationFrame(frame);
  }

  /* ---------- tiles + per-beam svg construction ---------- */

  function setFocus(i) {
    focusIndex = i;
    root.toggleAttribute('data-focus', i !== null);
    toolEls.forEach((el, k) => el?.toggleAttribute('data-tip', k === i));
    lineEls.forEach((el, k) => el?.toggleAttribute('data-focus', k === i));
    pulseEls.forEach((el, k) => el?.toggleAttribute('data-focus', k === i));
    if (i === null) root._beamArmed = null;
  }

  function createTile() {
    const a = document.createElement('a');
    a.className = 'beam__tool';
    a.target = '_blank';
    a.rel = 'noopener';
    a.innerHTML = `
      <span class="beam__ring"></span>
      <span class="beam__logo" aria-hidden="true"><span class="beam__mono"></span></span>
      <span class="beam__dot-status" aria-hidden="true"></span>
      <span class="beam__tip" aria-hidden="true"></span>`;
    a.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') setFocus(Number(a.dataset.index)); });
    a.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse' && focusIndex === Number(a.dataset.index)) setFocus(null); });
    a.addEventListener('focusin', () => { if (a.matches(':focus-visible')) setFocus(Number(a.dataset.index)); });
    a.addEventListener('focusout', () => { if (focusIndex === Number(a.dataset.index)) setFocus(null); });
    a.addEventListener('pointerdown', (e) => { root._beamPointer = e.pointerType; });
    a.addEventListener('click', (e) => {
      const i = Number(a.dataset.index);
      const touch = root._beamPointer === 'touch';
      root._beamPointer = null;
      if (!touch || e.detail === 0) return;
      const key = a.href || String(i);
      if (root._beamArmed !== key) {
        e.preventDefault();
        root._beamArmed = key;
        setFocus(i);
      } else {
        root._beamArmed = null;
      }
    });
    return a;
  }

  function buildPaths(count) {
    defs.querySelectorAll('linearGradient').forEach((g) => g.remove());
    linesG.innerHTML = '';
    pulsesG.innerHTML = '';
    gradEls = [];
    lineEls = [];
    pulseEls = [];
    lengths.length = 0;
    pulseStart.length = 0;

    for (let i = 0; i < count; i++) {
      const grad = document.createElementNS('http://www.w3.org/2000/svg', 'linearGradient');
      grad.setAttribute('id', `${uid}-g${i}`);
      grad.setAttribute('gradientUnits', 'userSpaceOnUse');
      grad.innerHTML = `<stop offset="0" class="beam__stop-tail"></stop><stop offset="0.6" class="beam__stop-mid"></stop><stop offset="1" class="beam__stop-head"></stop>`;
      defs.appendChild(grad);
      gradEls[i] = grad;

      const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      line.setAttribute('class', 'beam__line');
      linesG.appendChild(line);
      lineEls[i] = line;

      const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      g.setAttribute('class', 'beam__pulse');
      g.innerHTML = `<path class="beam__core" stroke="url(#${uid}-g${i})"></path>`;
      pulsesG.appendChild(g);
      pulseEls[i] = g;

      pulseStart[i] = null;
    }
  }

  function resetPulseState() {
    queue = [];
    nextCycle = 0;
    syncFrom = 0;
    syncTo = 0;
    wasSyncing = false;
    morphStart = 0;
    from = [];
    to = [];
    shown = [];
    lastPos = null;
    lastStack = null;
    offSet.clear();
    pulseStart.fill(null);
    for (let i = 0; i < n; i++) hide(i);
    hub.removeAttribute('data-syncing');
    setFocus(null);
  }

  function updateTile(a, s, i) {
    a.dataset.index = String(i);
    a.dataset.status = s.status || 'checking';
    a.toggleAttribute('data-off', s.status === 'offline');
    a.href = s.url || `https://${s.host}`;
    a.setAttribute('aria-label', `${s.name}, ${STATUS_LABEL[s.status] || s.status}. ${s.host}. Opens in a new tab.`);
    a.querySelector('.beam__mono').textContent = initials(s.name);
    a.querySelector('.beam__dot-status').dataset.status = s.status || 'checking';
    const tip = a.querySelector('.beam__tip');
    const suffix = s.status === 'offline' ? ' · Offline'
      : s.status === 'degraded' ? ' · Degraded'
      : s.status === 'checking' ? ' · Checking' : '';
    tip.textContent = s.name + suffix;
  }

  function syncBeamState() {
    offSet.clear();
    for (let i = 0; i < n; i++) {
      const s = ordered[i];
      const off = s.status === 'offline';
      if (off) offSet.add(i);
      lineEls[i]?.toggleAttribute('data-off', off);
      lineEls[i].dataset.status = s.status || 'checking';
      pulseEls[i]?.toggleAttribute('data-off', off);
      pulseEls[i].dataset.status = s.status || 'checking';
      if (gradEls[i]) gradEls[i].style.setProperty('--beam-pulse', s.status === 'degraded' ? 'var(--warn)' : 'var(--accent)');
    }
  }

  function updateChip(services) {
    const total = services.length;
    const off = services.filter((s) => s.status === 'offline').length;
    const deg = services.filter((s) => s.status === 'degraded').length;
    const checking = services.filter((s) => s.status === 'checking').length;
    const online = services.filter((s) => s.status === 'online').length;

    let txt;
    if (!total) txt = 'No services';
    else if (checking === total) txt = 'Checking…';
    else {
      const parts = [];
      if (off) parts.push(`${off} down`);
      if (deg) parts.push(`${deg} degraded`);
      if (online) parts.push(`${online} up`);
      if (checking) parts.push(`${checking} checking`);
      txt = parts.join(' · ') || 'Checking…';
    }

    statusEl.textContent = txt;
    dot.toggleAttribute('data-idle', total === 0 || off === total);
  }

  function update(services, portal) {
    const list = Array.isArray(services) ? services : [];

    // Balanced two-sided split. `list` arrives in the server's stable order
    // (category/project/name), so live status updates keep each node's side;
    // only a change to the filtered host set rebuilds the tiles.
    const next = list;
    const nextNLeft = Math.ceil(next.length / 2);
    const nextSig = next.map((s) => s.host).join('|');

    const rebuilt = nextSig !== sig || nextNLeft !== nLeft;
    if (rebuilt) {
      sig = nextSig;
      nLeft = nextNLeft;
      inGroup.innerHTML = '';
      outGroup.innerHTML = '';
      toolEls = [];
      ringEls = [];
      next.forEach((s, i) => {
        const a = createTile();
        (i < nLeft ? inGroup : outGroup).appendChild(a);
        toolEls[i] = a;
        ringEls[i] = a.querySelector('.beam__ring');
      });
      buildPaths(next.length);
      resetPulseState();
      requestAnimationFrame(() => measure());
    }

    ordered = next;
    n = next.length;

    for (let i = 0; i < n; i++) updateTile(toolEls[i], ordered[i], i);
    syncBeamState();
    updateChip(list);

    root.setAttribute('aria-label', `Service map for ${portal || 'the portal'}: ${list.length} service${list.length === 1 ? '' : 's'}.`);

    if (visible) kick();
  }

  /* ---------- observers ---------- */

  const ro = new ResizeObserver(() => measure());
  ro.observe(root);

  const io = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    if (visible) {
      nextCycle = performance.now() + 400;
      kick();
    } else {
      queue = [];
      for (let i = 0; i < n; i++) hide(i);
      syncTo = 0;
      if (wasSyncing) { wasSyncing = false; hub.removeAttribute('data-syncing'); }
    }
  });
  io.observe(root);

  const onReduceChange = () => {
    if (reduceMQ.matches) {
      queue = [];
      syncFrom = 0;
      syncTo = 0;
      wasSyncing = false;
      hub.removeAttribute('data-syncing');
      for (let i = 0; i < n; i++) hide(i);
      return;
    }
    measure();
    kick();
  };
  reduceMQ.addEventListener?.('change', onReduceChange);

  function destroy() {
    ro.disconnect();
    io.disconnect();
    reduceMQ.removeEventListener?.('change', onReduceChange);
    cancelAnimationFrame(raf);
    mount.innerHTML = '';
  }

  return { update, destroy, measure };
}
