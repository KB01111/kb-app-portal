const $ = (s) => document.querySelector(s);
const list = $('#list'), q = $('#q');
let data = null, filter = 'all', seen = new Set(), firstRender = true;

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
  list.innerHTML = '<div class="group skeleton"><div class="cards">' + Array.from({ length: 6 }, () =>
    '<div class="card"><div class="card-head"><div class="sk" style="width:40px;height:40px;border-radius:11px"></div><div><div class="sk" style="width:55%;margin-bottom:8px"></div><div class="sk" style="width:80%;height:10px"></div></div></div><div class="card-foot"><div class="sk" style="width:70px;height:20px;border-radius:999px"></div></div></div>').join('') + '</div></div>';
}

function card(s) {
  const worker = s.kind === 'worker';
  const lat = s.latency != null ? s.latency + ' ms' : (s.code ? 'HTTP ' + s.code : '');
  const dur = s.status === 'checking' ? '' : (s.status === 'online' ? 'up ' : 'since ') + ago(s.since).replace(' ago', '');
  return `<a class="card${firstRender || seen.has(s.host) ? '' : ' enter'}" data-s="${s.status}" data-k="${worker ? 'worker' : 'app'}" href="${esc(s.url)}" target="_blank" rel="noopener" aria-label="${esc(s.name)}, ${LABEL[s.status]}. Open ${esc(s.host)}">
    <div class="card-head">
      <span class="mono" aria-hidden="true">${esc(s.name.trim().charAt(0) || '?')}</span>
      <span class="name"><strong>${esc(s.name)}${s.isNew ? '<span class="tag">New</span>' : ''}</strong><span class="host">${esc(s.host)}</span></span>
      ${arrow}
    </div>
    <div class="card-foot">
      <span class="state" data-s="${s.status}"><i></i>${LABEL[s.status]}</span>
      <span class="num" title="Response time and time in this state">${[lat, dur].filter(Boolean).join(' · ')}</span>
      <span class="kind">${worker ? 'Worker' : 'App'}</span>
    </div>
  </a>`;
}

function render() {
  if (!data) return;
  const all = data.services;
  const counts = { all: all.length, online: all.filter(s => s.status === 'online').length, offline: all.filter(s => s.status === 'offline' || s.status === 'degraded').length };
  $('#n-all').textContent = counts.all; $('#n-online').textContent = counts.online; $('#n-offline').textContent = counts.offline;
  $('#domain').textContent = data.portal;

  const checking = all.some(s => s.status === 'checking');
  const h = $('#headline'), sub = $('#subline');
  if (!all.length) { h.textContent = 'No services yet'; sub.textContent = ''; }
  else if (checking) { h.textContent = 'Checking your services…'; sub.textContent = ''; }
  else if (counts.offline === 0) { h.textContent = all.length === 1 ? 'Your service is online' : `All ${all.length} services are online`; sub.textContent = 'Everything under ' + data.portal + ' is responding.'; }
  else { h.innerHTML = `<span class="bad">${counts.offline} of ${all.length}</span> ${all.length === 1 ? 'service is' : 'services are'} down`; sub.textContent = all.filter(s => s.status !== 'online' && s.status !== 'checking').map(s => s.name).join(' · '); }
  document.title = (counts.offline ? `(${counts.offline} down) ` : '') + 'Helios · ' + data.portal;

  const term = q.value.trim().toLowerCase();
  const shown = all.filter(s => (filter === 'all' || (filter === 'online' ? s.status === 'online' : s.status === 'offline' || s.status === 'degraded'))
    && (!term || (s.name + ' ' + s.host + ' ' + s.project).toLowerCase().includes(term)));

  if (!shown.length) {
    const d = data.discovery;
    if (!all.length && d.error === 'not-configured') {
      list.innerHTML = `<div class="empty"><h2>Connect Dokploy to discover apps</h2><p>Set <code>DOKPLOY_URL</code> and <code>DOKPLOY_API_KEY</code> on this portal's Dokploy app. Every domain you add under <code>*.${esc(data.portal)}</code> will then appear here automatically.</p></div>`;
    } else if (!all.length) {
      list.innerHTML = `<div class="empty"><h2>No apps found under ${esc(data.portal)}</h2><p>${d.ok === false && d.error ? 'Dokploy could not be reached: ' + esc(d.error) + '. ' : ''}Add a domain ending in <code>.${esc(data.portal)}</code> to an app in Dokploy and it will show up within a minute.</p></div>`;
    } else {
      list.innerHTML = `<div class="empty"><h2>Nothing matches</h2><p>Try a different search or switch the status filter back to All.</p></div>`;
    }
  } else {
    const groups = new Map();
    for (const s of shown) (groups.get(s.project) || groups.set(s.project, []).get(s.project)).push(s);
    list.innerHTML = [...groups].map(([p, items]) =>
      `<section class="group"><h2>${esc(p)} <small>${items.length}</small></h2><div class="cards">${items.map(card).join('')}</div></section>`).join('');
  }
  all.forEach(s => seen.add(s.host));
  firstRender = false;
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
document.querySelectorAll('.seg button').forEach(b => b.addEventListener('click', () => {
  filter = b.dataset.f;
  document.querySelectorAll('.seg button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
  render();
}));
addEventListener('keydown', (e) => {
  if (e.key === '/' && document.activeElement !== q && !e.metaKey && !e.ctrlKey) { e.preventDefault(); q.focus(); }
  if (e.key === 'Escape' && document.activeElement === q) { q.value = ''; q.blur(); render(); }
});
$('#refresh').addEventListener('click', async (e) => {
  const b = e.currentTarget; b.disabled = true;
  try { await fetch('/api/refresh', { method: 'POST' }); } finally { b.disabled = false; }
});
