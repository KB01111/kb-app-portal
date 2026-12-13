// KB Helios portal: discovers hosted apps from Dokploy, health-checks them, streams updates.
import http from 'node:http';
import https from 'node:https';
import httpMod from 'node:http';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const env = process.env;
const PORT = Number(env.PORT || 3000);
const DOKPLOY_URL = (env.DOKPLOY_URL || '').replace(/\/+$/, '');
const API_KEY = env.DOKPLOY_API_KEY || '';
const DOMAIN = (env.PORTAL_DOMAIN || 'kbhelios.dpdns.org').toLowerCase();
const HIDE = new Set((env.HIDE_HOSTS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean));
HIDE.add(DOMAIN);
const DISCOVERY_MS = Math.max(15, Number(env.DISCOVERY_INTERVAL_SEC || 60)) * 1000;
const CHECK_MS = Math.max(5, Number(env.CHECK_INTERVAL_SEC || 20)) * 1000;
const TIMEOUT_MS = 6000;
// Checks go straight to Traefik on the Docker network (bypassing Cloudflare/Access, which would answer for every host).
const ORIGIN_HOST = env.ORIGIN_HOST || 'dokploy-traefik';
const ORIGIN_PORT = Number(env.ORIGIN_PORT || 443);
let originReachable = true;
const CF_TOKEN = env.CF_API_TOKEN || '';
const CF_ACCOUNT = env.CF_ACCOUNT_ID || '';

function probeOrigin(host, path, tls) {
  return new Promise((resolve, reject) => {
    const mod = tls ? https : httpMod;
    const req = mod.request({
      host: ORIGIN_HOST, port: tls ? ORIGIN_PORT : 80, path, method: 'GET', timeout: TIMEOUT_MS,
      headers: { host, 'user-agent': 'kb-portal-health/1.0' },
      ...(tls ? { servername: host, rejectUnauthorized: false } : {}),
    }, (res) => {
      const chunks = []; let n = 0;
      res.on('data', (c) => { if (n < 64) { chunks.push(c); n += c.length; } else res.destroy(); });
      res.on('close', () => resolve({ code: res.statusCode, body: Buffer.concat(chunks).toString().slice(0, 64) }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

async function probePublic(url) {
  const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'user-agent': 'kb-portal-health/1.0' } });
  const code = res.status;
  const body = code === 404 ? (await res.text()).slice(0, 64) : '';
  res.body?.cancel?.().catch(() => {});
  return { code, body };
}

let extra = [];
try { extra = JSON.parse(readFileSync(join(ROOT, 'services.extra.json'), 'utf8')); } catch {}

/** @type {Map<string, any>} */
const services = new Map();
let discovery = { ok: false, error: DOKPLOY_URL && API_KEY ? 'pending' : 'not-configured', at: null };
const clients = new Set();
let version = 0;

const dokploy = async (path) => {
  const res = await fetch(`${DOKPLOY_URL}/api/${path}`, {
    headers: { 'x-api-key': API_KEY, accept: 'application/json' },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`${path} -> ${res.status}`);
  const body = await res.json();
  return body?.json ?? body?.data ?? body;
};

let workersOk = true;
const cf = async (path) => {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT}/${path}`, {
    headers: { authorization: `Bearer ${CF_TOKEN}` }, signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`cf ${path} -> ${res.status}`);
  return (await res.json()).result;
};

/** Cloudflare Workers that have a public URL (custom domain or workers.dev). */
async function discoverWorkers() {
  const out = [];
  const [sub, scripts, domains] = await Promise.all([cf('workers/subdomain'), cf('workers/scripts'), cf('workers/domains')]);
  const custom = new Map();
  for (const d of domains || []) if (d.enabled !== false) custom.set(d.service, [...(custom.get(d.service) || []), d.hostname.toLowerCase()]);
  const flags = await Promise.allSettled(scripts.map(sc => cf(`workers/scripts/${encodeURIComponent(sc.id)}/subdomain`)));
  scripts.forEach((sc, i) => {
    const hosts = [...(custom.get(sc.id) || [])];
    if (flags[i].status === 'fulfilled' && flags[i].value?.enabled && sub?.subdomain) hosts.push(`${sc.id}.${sub.subdomain}.workers.dev`);
    // One card per worker: prefer the custom domain, else workers.dev.
    if (hosts[0] && !HIDE.has(hosts[0])) out.push({ host: hosts[0], name: sc.id, project: 'Cloudflare Workers', kind: 'worker', path: '/', https: true, category: 'workers', categoryLabel: 'Cloudflare Workers' });
  });
  return out;
}

const underDomain = (host) => host === DOMAIN || host.endsWith('.' + DOMAIN);
const inScope = (host) => host && underDomain(host) && !HIDE.has(host);

const KNOWN_CATS = {
  dokploy: { label: 'Dokploy', short: 'Dokploy', order: 0 },
  workers: { label: 'Cloudflare Workers', short: 'Workers', order: 1 },
  vercel: { label: 'Vercel', short: 'Vercel', order: 2 },
  other: { label: 'Other', short: 'Other', order: 3 },
};
const CAT_ALIASES = { cloudflare: 'workers', 'cloudflare-workers': 'workers', cf: 'workers', worker: 'workers', workers: 'workers', manual: 'other', other: 'other', dokploy: 'dokploy', vercel: 'vercel' };
const slugCat = (v) => String(v).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
function resolveCategory(raw, labelHint) {
  if (raw == null || !String(raw).trim()) return null;
  const slug = slugCat(raw);
  const id = KNOWN_CATS[slug] ? slug : CAT_ALIASES[slug];
  if (id) return { category: id, categoryLabel: KNOWN_CATS[id].label };
  if (!slug) return null;
  return { category: slug, categoryLabel: String(labelHint || raw).trim() || slug };
}
const inferCategory = (host) => host.endsWith('.vercel.app')
  ? { category: 'vercel', categoryLabel: 'Vercel' }
  : host.endsWith('.workers.dev')
    ? { category: 'workers', categoryLabel: 'Cloudflare Workers' }
    : { category: 'other', categoryLabel: 'Other' };
const explicitCategory = (e) => resolveCategory(e.category || e.hosting || e.provider || e.platform, e.categoryLabel);
const categoryOrder = (s) => KNOWN_CATS[s.category]?.order ?? 4;

async function discover() {
  const found = new Map();
  if (DOKPLOY_URL && API_KEY) {
    try {
      const projects = await dokploy('project.all');
      const jobs = [];
      for (const p of projects) for (const env of p.environments || []) {
        for (const a of env.applications || []) jobs.push({ p, kind: 'app', id: a.applicationId, name: a.name, q: `domain.byApplicationId?applicationId=${encodeURIComponent(a.applicationId)}` });
        for (const c of env.compose || []) jobs.push({ p, kind: 'compose', id: c.composeId, name: c.name, q: `domain.byComposeId?composeId=${encodeURIComponent(c.composeId)}` });
      }
      const results = await Promise.allSettled(jobs.map(j => dokploy(j.q)));
      results.forEach((r, i) => {
        if (r.status !== 'fulfilled' || !Array.isArray(r.value)) return;
        const j = jobs[i];
        for (const d of r.value) {
          const host = String(d.host || '').toLowerCase();
          if (!inScope(host) || found.has(host)) continue;
          found.set(host, { host, name: j.name, project: j.p.name, description: j.p.description || '', kind: j.kind, path: d.path || '/', https: d.https !== false, category: 'dokploy', categoryLabel: 'Dokploy' });
        }
      });
      discovery = { ok: true, error: null, at: Date.now() };
    } catch (err) {
      discovery = { ok: false, error: String(err.message || err), at: Date.now() };
    }
  }
  if (CF_TOKEN && CF_ACCOUNT) {
    try { for (const w of await discoverWorkers()) if (!found.has(w.host)) found.set(w.host, w); workersOk = true; }
    catch (e) { workersOk = false; if (env.DEBUG_CHECK) console.log('workers discovery failed', e.message); }
  }
  for (const e of extra) {
    const host = String(e.host || '').toLowerCase();
    if (!host) continue;
    const explicit = explicitCategory(e);
    const cat = explicit || inferCategory(host);
    const existing = found.get(host);
    if (existing) {
      // Explicit category overrides a discovered service's category only,
      // keeping its discovered name/project/kind (e.g. Dokploy info).
      if (explicit) Object.assign(existing, cat);
      if (e.name) existing.name = e.name; if (e.project) existing.project = e.project; if (e.path) existing.path = e.path; if (e.https !== undefined) existing.https = e.https !== false;
      continue;
    }
    found.set(host, { host, name: e.name || host, project: e.project || 'Other', kind: 'manual', path: e.path || '/', https: e.https !== false, ...cat });
  }
  let changed = false;
  for (const [host, info] of found) {
    if (!services.has(host)) {
      services.set(host, { ...info, status: 'checking', latency: null, code: null, checkedAt: null, firstSeen: Date.now(), since: Date.now(), isNew: started });
      changed = true;
      check(host);
    } else {
      const s = services.get(host);
      const merged = { ...s, ...info };
      if (JSON.stringify([s.name, s.project, s.path, s.kind, s.category, s.categoryLabel]) !== JSON.stringify([merged.name, merged.project, merged.path, merged.kind, merged.category, merged.categoryLabel])) changed = true;
      Object.assign(s, info);
    }
  }
  for (const [host, sv] of [...services]) if (!found.has(host) && (sv.kind === 'worker' ? workersOk : (discovery.ok || !DOKPLOY_URL))) { services.delete(host); changed = true; }
  if (changed) broadcast();
}

async function check(host) {
  const s = services.get(host);
  if (!s) return;
  const url = `${s.https ? 'https' : 'http'}://${host}${s.path && s.path !== '/' ? s.path : '/'}`;
  const t0 = performance.now();
  let status = 'offline', code = null;
  try {
    let r;
    const path = s.path && s.path !== '/' ? s.path : '/';
    // External hosting is probed publicly; in-domain Dokploy apps (app/compose)
    // always probe via the Traefik origin, even if their category is overridden.
    const external = (s.kind === 'app' || s.kind === 'compose') && underDomain(s.host) ? false
      : (s.kind === 'worker' || s.category === 'workers' || s.category === 'vercel' || !underDomain(s.host));
    if (external) r = await probePublic(url);
    else if (originReachable) {
      try { r = await probeOrigin(host, path, s.https); }
      catch (e) {
        if (['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH'].includes(e.code)) { originReachable = false; r = await probePublic(url); }
        else throw e;
      }
    } else r = await probePublic(url);
    code = r.code;
    if (!external && code === 404 && r.body.trim() === '404 page not found') status = 'offline'; // Traefik: no route/container
    else if ([502, 503, 504].includes(code)) status = 'offline';
    else if (code >= 500) status = 'degraded';
    else status = 'online';
  } catch (e) { status = "offline"; if (env.DEBUG_CHECK) console.log("check failed", host, e.message); }
  const latency = status === 'offline' ? null : Math.round(performance.now() - t0);
  const prev = s.status;
  s.status = status; s.code = code; s.latency = latency; s.checkedAt = Date.now();
  if (prev !== status) { s.since = Date.now(); if (prev !== 'checking') s.isNew = false; }
  if (s.isNew && Date.now() - s.firstSeen > 10 * 60 * 1000) s.isNew = false;
  version++;
}

async function checkAll() {
  await Promise.allSettled([...services.keys()].map(check));
  broadcast();
}

const snapshot = () => ({
  portal: DOMAIN,
  generatedAt: Date.now(),
  discovery,
  services: [...services.values()].map(({ host, name, project, description, kind, status, latency, code, checkedAt, since, isNew, https, category, categoryLabel }) => {
    const cat = category ? { category, categoryLabel: categoryLabel || KNOWN_CATS[category]?.label || category }
      : kind === 'worker' ? { category: 'workers', categoryLabel: 'Cloudflare Workers' }
      : kind === 'app' || kind === 'compose' ? { category: 'dokploy', categoryLabel: 'Dokploy' }
      : inferCategory(host);
    return { host, name, project, description, kind, ...cat, status, latency, code, checkedAt, since, isNew, url: `${kind === 'manual' && https === false ? 'http' : 'https'}://${host}` };
  })
    .sort((a, b) => categoryOrder(a) - categoryOrder(b) || (categoryOrder(a) === 4 ? a.categoryLabel.localeCompare(b.categoryLabel) : 0) || a.project.localeCompare(b.project) || a.name.localeCompare(b.name)),
});

function broadcast() {
  const payload = `event: snapshot\ndata: ${JSON.stringify(snapshot())}\n\n`;
  for (const res of clients) res.write(payload);
}

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json' };
const SEC_HEADERS = {
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
};

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/healthz') { res.writeHead(200); return res.end('ok'); }
  // No http->https redirect here: behind the Cloudflare Tunnel, Traefik(:80) sets
  // x-forwarded-proto: http even for edge-HTTPS requests, so redirecting loops.
  // The CF edge (Always Use HTTPS) handles the public http->https upgrade.
  if (url.pathname === '/api/services') {
    res.writeHead(200, { ...SEC_HEADERS, 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify(snapshot()));
  }
  if (url.pathname === '/api/events') {
    res.writeHead(200, { ...SEC_HEADERS, 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.write(`retry: 3000\nevent: snapshot\ndata: ${JSON.stringify(snapshot())}\n\n`);
    clients.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    req.on('close', () => { clearInterval(ping); clients.delete(res); });
    return;
  }
  if (url.pathname === '/api/refresh' && req.method === 'POST') {
    await discover(); await checkAll();
    res.writeHead(204); return res.end();
  }
  const rel = url.pathname === '/' ? 'index.html' : normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
  if (rel.includes('..')) { res.writeHead(400); return res.end(); }
  try {
    const data = await readFile(join(ROOT, 'public', rel));
    res.writeHead(200, { ...SEC_HEADERS, 'content-type': MIME[extname(rel)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  } catch { res.writeHead(404, { ...SEC_HEADERS, 'content-type': 'text/plain' }); res.end('Not found'); }
}).listen(PORT, () => console.log(`portal on :${PORT} (${DOKPLOY_URL ? 'dokploy discovery on' : 'manual services only'})`));

let started = false;
await discover();
started = true;
await checkAll();
setInterval(discover, DISCOVERY_MS);
setInterval(checkAll, CHECK_MS);
