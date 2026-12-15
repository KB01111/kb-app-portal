# KB Helios portal

Portal for `https://kbhelios.dpdns.org/`. Lists every app under `*.kbhelios.dpdns.org`, checks if each is up, and updates live.

- Discovery: queries the Dokploy API every 60s for application/compose domains (new subdomains appear automatically, marked "New").
- Health: server-side HTTPS check every 20s (502/503/504 or Traefik "404 page not found" = Offline; other 5xx = Degraded).
- Live: Server-Sent Events push changes to open tabs. Zero npm dependencies.

## Deploy on Dokploy
1. Push this repo to GitHub; in Dokploy create an **Application** from it (Build type: Dockerfile, port 3000).
2. Environment: `DOKPLOY_URL`, `DOKPLOY_API_KEY` (Settings > Profile > API/CLI), optional `HIDE_HOSTS`. See `.env.example`.
3. Domain: add `kbhelios.dpdns.org`, HTTPS on, port 3000 (for Traefik routing).
4. Cloudflare Tunnel (`dokploy-helios`) ingress: `kbhelios.dpdns.org` and `*.kbhelios.dpdns.org` -> `http://dokploy-traefik:80`; `dokploy.kbhelios.dpdns.org` -> `http://dokploy:3000`.
5. DNS in the Cloudflare zone `kbhelios.dpdns.org`: apex and wildcard CNAMEs to `<tunnel-id>.cfargotunnel.com`, Proxied (orange cloud). Never leave the apex DNS-only / as an A record to a bare IP — visitors then reach the origin's self-signed cert and Chrome shows "Your connection to this site is not secure".
6. Auto-deploy: a GitHub webhook on this repo (push events) posts to Dokploy's `/api/deploy/<token>` URL (Dokploy → kb-portal → Deployments tab). Dokploy's **Auto Deploy** is on and its git branch is `master` (the repo's default branch), so every push/merge to `master` redeploys automatically — no manual Deploy click needed. If deploys stop, check Recent Deliveries under repo Settings → Webhooks; note that regenerating the token in Dokploy requires updating the webhook URL to match. (Push-to-master auto-deploy verified 2026-12-15.)

## Categories & hosting

Every service is assigned a category (shown as the card pill and used for the "Hosted on" filter, grouped in order Dokploy → Cloudflare Workers → Vercel → Other → any custom categories):

- **Auto-assignment by source:** Dokploy-discovered apps/composes → Dokploy; Cloudflare Workers discovered via the CF API → Cloudflare Workers; manual entries (below) → their explicit category, or inferred from the host: `*.vercel.app` → Vercel, `*.workers.dev` → Cloudflare Workers, otherwise Other.
- **Manual entries:** add `{ "name", "host", "project" }` entries to `services.extra.json`, optionally with a `category` field (aliases `hosting`/`provider`/`platform` also accepted). Known values: `dokploy`, `workers`, `vercel`, `other`; aliases `cloudflare`/`cf`/`worker` → `workers` and `manual` → `other`. Any other value becomes a custom category: the id is a slug of the value and the original value is kept as its label.
- **Override:** if a `services.extra.json` entry has an explicit category and its `host` matches a discovered service, that service's category/label are overridden while its discovered kind is kept (its name/project are kept too, unless the entry also sets them).
- **Vercel apps** are added as manual entries, e.g. `{ "name": "My app", "host": "my-app.vercel.app", "category": "vercel" }` (the `.vercel.app` suffix alone also infers it). There is no Vercel API token or Vercel discovery in this portal. External hosts (Workers/Vercel and anything outside `*.kbhelios.dpdns.org`) are health-checked publicly rather than via the Traefik origin.
