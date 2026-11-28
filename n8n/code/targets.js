// ── Targets ─────────────────────────────────────────────────────────
// Endpoints checked every 5 minutes. A target is DOWN when it doesn't answer
// or answers with HTTP 5xx. 401/403/302 count as UP (the service is alive,
// it just wants a login).
const TARGETS = [
  { name: 'n8n',         url: 'https://n8n.example.com/healthz' },
  { name: 'nextcloud',   url: 'https://nextcloud.example.com/status.php' },
  { name: 'vaultwarden', url: 'https://vault.example.com/alive' },
  { name: 'jellyfin',    url: 'https://jellyfin.example.com/health' },
  { name: 'seerr',       url: 'https://requests.example.com/api/v1/status' },
  { name: 'headscale',   url: 'https://hs.example.com/health' },
];

return TARGETS.map((t) => ({ json: t }));
