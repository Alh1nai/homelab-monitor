// ── Format for Signal ───────────────────────────────────────────────
// signal-cli-rest-api: POST /v2/send { number, recipients, message }

// ===== settings =====
const SIGNAL_URL = 'http://signal-api:8080/v2/send'; // container name on n8n's network
const FROM = '+10000000000';                         // the number registered in signal-api
const TO = ['+10000000000'];                         // phone numbers or 'group.xxxxx' ids
const PREFIX = '🏠 homelab';
// ====================

return $input.all().map((i) => ({
  json: {
    signal_url: SIGNAL_URL,
    number: FROM,
    recipients: TO,
    message: `${PREFIX}\n\n${i.json.message}`,
  },
}));
