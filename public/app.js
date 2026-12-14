import { mountBeam } from './beam.js';

const $ = (s) => document.querySelector(s);
const list = $('#list'), q = $('#q'), statusSeg = $('#status-seg'), hostSeg = $('#host-seg');
const viewSeg = $('#view-seg'), beamView = $('#beam-view'), beamMount = $('#beam'), beamEmpty = $('#beam-empty');
const beam = mountBeam(beamMount);
let data = null, filter = 'all', hostFilter = 'all', view = 'list';

const params = new URLSearchParams(location.search);
if (['all', 'online', 'offline'].includes(params.get('status'))) filter = params.get('status');
hostFilter = (params.get('category') || params.get('host') || 'all').trim().toLowerCase() || 'all';
view = params.get('view') === 'map' ? 'map' : 'list';
if (params.has('q')) q.value = params.get('q') || '';
function syncUrl() {
  const u = new URL(location.href);
  if (filter === 'all') u.searchParams.delete('status'); else u.searchParams.set('status', filter);
  if (hostFilter === 'all') { u.searchParams.delete('category'); u.searchParams.delete('host'); } else u.searchParams.set('category', hostFilter);
  if (view === 'map') u.searchParams.set('view', 'map'); else u.searchParams.delete('view');
  const term = q.value;
  if (term) u.searchParams.set('q', term); else u.searchParams.delete('q');
  history.replaceState(null, '', u.pathname + u.search);
}

const KNOWN_CATS = {
  dokploy: { label: 'Dokploy', short: 'Dokploy', order: 0 },
  workers: { label: 'Cloudflare Workers', short: 'Workers', order: 1 },
  vercel: { label: 'Vercel', short: 'Vercel', order: 2 },
  other: { label: 'Other', short: 'Other', order: 3 },
};
function catOf(s) {
  let id = s.category;
  if (!id) { // fallback if an old snapshot lacks category
    const host = s.host || '';
    if (s.kind === 'worker') id = 'workers';
    else if (host.endsWith('.vercel.app')) id = 'vercel';
    else if (host.endsWith('.workers.dev')) id = 'workers';
    else if (s.kind === 'app' || s.kind === 'compose') id = 'dokploy';
    else id = 'other';
  }
  const known = KNOWN_CATS[id];
  const label = s.categoryLabel || known?.label || id;
  return { id, label, short: known?.short || label, order: known?.order ?? 4 };
}
const byCat = (a, b) => a.order - b.order || (a.order === 4 ? a.label.localeCompare(b.label) : 0) || a.label.localeCompare(b.label);

function syncHostSeg(all) {
  const counts = new Map();
  for (const s of all) { const c = catOf(s); counts.set(c.id, { cat: c, n: (counts.get(c.id)?.n || 0) + 1 }); }
  const desired = [{ id: 'all', label: 'All hosting', n: all.length }, ...[...counts.values()].sort((a, b) => byCat(a.cat, b.cat)).map(({ cat, n }) => ({ id: cat.id, label: cat.label, n }))];
  const want = new Set(desired.map(d => d.id));
  for (const b of [...hostSeg.querySelectorAll('button')]) if (!want.has(b.dataset.cat)) b.remove();
  const existing = new Map([...hostSeg.querySelectorAll('button')].map(b => [b.dataset.cat, b]));
  desired.forEach((d, i) => {
    let b = existing.get(d.id);
    if (!b) {
      b = document.createElement('button');
      b.type = 'button'; b.dataset.cat = d.id;
      b.append(document.createTextNode(''), document.createElement('b'));
    }
    b.firstChild.nodeValue = d.label + ' ';
    b.querySelector('b').textContent = d.n;
    b.setAttribute('aria-pressed', String(hostFilter === d.id));
    if (hostSeg.children[i] !== b) hostSeg.insertBefore(b, hostSeg.children[i] || null);
  });
}

const LABEL = { online: 'Online', offline: 'Offline', degraded: 'Degraded', checking: 'Checking' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ago = (t) => {
  if (!t) return '—';
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return s + 's ago';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  return Math.floor(s / 86400) + 'd ago';
};
const arrow = '<svg class="go" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17 17 7M8 7h9v9"/></svg>';

function skeleton() {
  list.innerHTML = '<div class="group skeleton"><div class="rows">' + Array.from({ length: 6 }, () =>
    '<div class="row"><div><div class="sk" style="width:55%;margin-bottom:8px"></div><div class="sk" style="width:80%;height:10px"></div></div><div class="sk" style="width:70px;height:20px;border-radius:999px"></div></div>').join('') + '</div></div>';
}

function row(s) {
  const cat = catOf(s);
  const lat = s.latency != null ? s.latency + ' ms' : (s.code ? 'HTTP ' + s.code : '');
  const dur = s.status === 'checking' ? '' : (s.status === 'online' ? 'up ' : 'since ') + ago(s.since).replace(' ago', '');
  return `<a class="row" data-s="${s.status}" data-k="${esc(cat.id)}" data-kind="${esc(s.kind || '')}" href="${esc(s.url)}" target="_blank" rel="noopener" aria-label="${esc(s.name)}, ${LABEL[s.status]}. Open ${esc(s.host)}">
    <span class="name"><strong>${esc(s.name)}${s.isNew ? '<span class="tag">New</span>' : ''}</strong><span class="host">${esc(s.host)}</span></span>
    <span class="row-meta">
      <span class="state" data-s="${s.status}"><i></i>${LABEL[s.status]}</span>
      <span class="num" title="Response time and time in this state">${[lat, dur].filter(Boolean).join(' · ')}</span>
      <span class="kind">${esc(cat.short)}</span>
    </span>
    ${arrow}
  </a>`;
}

const STATUS_ORDER = { offline: 0, degraded: 1, checking: 2, online: 3 };
const byStatus = (a, b) => (STATUS_ORDER[a.status] ?? 4) - (STATUS_ORDER[b.status] ?? 4);

function render() {
  if (!data) return;
  const all = data.services;
  const counts = { all: all.length, online: all.filter(s => s.status === 'online').length, offline: all.filter(s => s.status === 'offline' || s.status === 'degraded').length };
  $('#n-all').textContent = counts.all; $('#n-online').textContent = counts.online; $('#n-offline').textContent = counts.offline;
  for (const b of statusSeg.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.f === filter));
  syncHostSeg(all);
  syncUrl();
  $('#domain').textContent = data.portal;

  const checking = all.some(s => s.status === 'checking');
  const h = $('#headline'), sub = $('#subline');
  if (!all.length) { h.textContent = 'No services yet'; sub.textContent = ''; }
  else if (checking) { h.textContent = 'Checking your services…'; sub.textContent = ''; }
  else if (counts.offline === 0) { h.textContent = all.length === 1 ? 'Your service is online' : `All ${all.length} services are online`; sub.textContent = 'Everything under ' + data.portal + ' is responding.'; }
  else { h.innerHTML = `<span class="bad">${counts.offline} of ${all.length}</span> ${all.length === 1 ? 'service is' : 'services are'} down`; sub.textContent = all.filter(s => s.status !== 'online' && s.status !== 'checking').map(s => s.name).join(' · '); }
  document.title = (counts.offline ? `(${counts.offline} down) ` : '') + 'Helios · ' + data.portal;

  const term = q.value.trim().toLowerCase();
  const shown = all.filter(s => {
    const cat = catOf(s);
    return (filter === 'all' || (filter === 'online' ? s.status === 'online' : s.status === 'offline' || s.status === 'degraded'))
      && (hostFilter === 'all' || cat.id === hostFilter)
      && (!term || (s.name + ' ' + s.host + ' ' + s.project + ' ' + cat.label + ' ' + cat.short + ' ' + cat.id).toLowerCase().includes(term));
  });

  if (!shown.length) {
    const d = data.discovery;
    if (!all.length && d.error === 'not-configured') {
      list.innerHTML = `<div class="empty"><h2>Connect Dokploy to discover apps</h2><p>Set <code>DOKPLOY_URL</code> and <code>DOKPLOY_API_KEY</code> on this portal's Dokploy app. Every domain you add under <code>*.${esc(data.portal)}</code> will then appear here automatically.</p></div>`;
    } else if (!all.length) {
      list.innerHTML = `<div class="empty"><h2>No apps found under ${esc(data.portal)}</h2><p>${d.ok === false && d.error ? 'Dokploy could not be reached: ' + esc(d.error) + '. ' : ''}Add a domain ending in <code>.${esc(data.portal)}</code> to an app in Dokploy and it will show up within a minute.</p></div>`;
    } else {
      list.innerHTML = `<div class="empty"><h2>Nothing matches</h2><p>Try a different search or switch the status filter back to All.</p><button type="button" class="btn" data-clear>Clear search and filters</button></div>`;
    }
  } else {
    const cats = new Map();
    for (const s of shown) {
      const cat = catOf(s);
      if (!cats.has(cat.id)) cats.set(cat.id, { cat, projects: new Map(), total: 0 });
      const g = cats.get(cat.id); g.total++;
      (g.projects.get(s.project) || g.projects.set(s.project, []).get(s.project)).push(s);
    }
    list.innerHTML = [...cats.values()].sort((a, b) => byCat(a.cat, b.cat)).map(({ cat, projects, total }) =>
      `<section class="group"><h2>${esc(cat.label)} <small>${total}</small></h2>${[...projects].map(([p, items]) =>
        `${p === cat.label || p === cat.short ? '' : `<h3 class="subhead">${esc(p)} <small>${items.length}</small></h3>`}<div class="rows">${[...items].sort(byStatus).map(row).join('')}</div>`).join('')}</section>`).join('');
  }

  if (view === 'map') {
    list.hidden = true;
    beamView.hidden = false;
    if (!shown.length) {
      beamMount.hidden = true;
      beamEmpty.hidden = false;
    } else {
      beamEmpty.hidden = true;
      beamMount.hidden = false;
      beam.update(shown, data.portal);
    }
  } else {
    list.hidden = false;
    beamView.hidden = true;
  }
}

function setLive(on) {
  const el = $('#live'); el.dataset.state = on ? 'on' : 'off';
  $('#live-text').textContent = on ? 'Live' : 'Reconnecting';
}

skeleton();
const es = new EventSource('/api/events');
es.addEventListener('snapshot', (e) => { data = JSON.parse(e.data); setLive(true); render(); });
es.onopen = () => setLive(true);
es.onerror = () => setLive(false);
setInterval(render, 15000); // keep relative times fresh

q.addEventListener('input', render);
statusSeg.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
  filter = b.dataset.f;
  for (const x of statusSeg.querySelectorAll('button')) x.setAttribute('aria-pressed', String(x === b));
  render();
}));
hostSeg.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-cat]');
  if (!b) return;
  hostFilter = b.dataset.cat;
  render();
});
viewSeg.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-v]');
  if (!b) return;
  view = b.dataset.v;
  for (const x of viewSeg.querySelectorAll('button')) x.setAttribute('aria-pressed', String(x === b));
  render();
});
for (const b of viewSeg.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.v === view));
document.addEventListener('click', (e) => {
  if (!e.target.closest('[data-clear]')) return;
  q.value = ''; filter = 'all'; hostFilter = 'all';
  render();
  q.focus();
});
for (const b of statusSeg.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.f === filter));
addEventListener('keydown', (e) => {
  if (e.key === '/' && document.activeElement !== q && !e.metaKey && !e.ctrlKey) { e.preventDefault(); q.focus(); }
  if (e.key === 'Escape' && document.activeElement === q) { q.value = ''; q.blur(); render(); }
});
$('#refresh').addEventListener('click', async (e) => {
  const b = e.currentTarget; b.disabled = true;
  try { await fetch('/api/refresh', { method: 'POST' }); } finally { b.disabled = false; }
});
