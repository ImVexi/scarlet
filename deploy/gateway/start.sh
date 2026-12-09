#!/bin/sh
# Prepare the browser session and start Caddy.
#   - the engine's workspace token is handed to the page as window.__SCARLET_BROWSER__
#   - the password file is turned into a bcrypt hash for Basic auth (never printed)
set -eu

AUTH_FILE=/run/secrets/scarlet_basic_auth
TOKEN_FILE=/data/access-token
WEB=/srv/web

# The engine writes its token on first start; wait for it so the page isn't served without one.
i=0
until [ -s "$TOKEN_FILE" ]; do
  i=$((i + 1))
  [ "$i" -gt 120 ] && { echo "scarlet-gateway: no engine token after 120s" >&2; exit 1; }
  sleep 1
done

TOKEN=$(tr -d '\r\n' < "$TOKEN_FILE")
{
  printf 'window.__SCARLET_BROWSER__={url:"http://127.0.0.1:8732",token:"%s"};\n' "$TOKEN"
  # The workspace calls crypto.randomUUID(), which browsers only expose in a secure context (HTTPS or
  # localhost). This gateway is plain HTTP on a LAN address, so provide the same thing from getRandomValues.
  cat <<'JS'
if (typeof crypto !== "undefined" && typeof crypto.randomUUID !== "function") {
  crypto.randomUUID = function () {
    var b = new Uint8Array(16);
    crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    var h = Array.prototype.map.call(b, function (x) { return x.toString(16).padStart(2, "0"); }).join("");
    return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
  };
}
JS
} > "$WEB/scarlet-session.js"
chmod 644 "$WEB/scarlet-session.js"

if ! grep -q 'scarlet-session.js' "$WEB/index.html"; then
  sed -i 's#</head>#<script src="/scarlet-session.js"></script></head>#' "$WEB/index.html"
fi

SCARLET_BASIC_HASH=$(caddy hash-password --plaintext "$(tr -d '\r\n' < "$AUTH_FILE")")
export SCARLET_BASIC_HASH

exec caddy run --config /gateway/Caddyfile --adapter caddyfile
