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

Non-Dokploy links: add `{ "name", "host", "project" }` entries to `services.extra.json`.
