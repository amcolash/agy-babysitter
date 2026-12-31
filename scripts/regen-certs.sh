#!/usr/bin/env bash
set -euo pipefail

# Regenerate local HTTPS certificates for agy-babysitter using mkcert.
#
# Usage:
#   npm run certs:regen
#   npm run certs:regen -- 192.168.1.200 myhost.local
#   npm run certs:regen -- --restart
#
# To permanently add addresses, edit DEFAULT_HOSTS below or set TLS_HOSTS in .env
# (comma- or space-separated, e.g. TLS_HOSTS=192.168.1.106,cachyos-x8664.local).

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
CERT_DIR="$ROOT_DIR/certs"
CERT_FILE="$CERT_DIR/cert.pem"
KEY_FILE="$CERT_DIR/key.pem"

# Default SAN entries included in every generated certificate
DEFAULT_HOSTS=(
  "localhost"
  "127.0.0.1"
  "::1"
  "192.168.1.106"
  "cachyos-x8664.local"
)

RESTART_SERVICE=false
EXTRA_HOSTS=()

for arg in "$@"; do
  case "$arg" in
    --restart|-r)
      RESTART_SERVICE=true
      ;;
    --help|-h)
      sed -n '3,12p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      EXTRA_HOSTS+=("$arg")
      ;;
  esac
done

# Locate mkcert (include Homebrew path in case invoked from a non-interactive shell)
export PATH="/home/linuxbrew/.linuxbrew/bin:/usr/local/bin:$PATH"
if ! command -v mkcert >/dev/null 2>&1; then
  echo "Error: mkcert not found in PATH." >&2
  exit 1
fi

# Collect hosts: DEFAULT_HOSTS + optional TLS_HOSTS from .env + CLI arguments
ALL_HOSTS=("${DEFAULT_HOSTS[@]}")

if [[ -f "$ROOT_DIR/.env" ]]; then
  ENV_TLS_HOSTS="$(grep -E '^[[:space:]]*TLS_HOSTS=' "$ROOT_DIR/.env" | tail -n 1 | cut -d= -f2- | tr -d '"' | tr -d "'" || true)"
  if [[ -n "$ENV_TLS_HOSTS" ]]; then
    # Split on commas or whitespace
    IFS=', ' read -r -a PARSED_ENV_HOSTS <<< "$ENV_TLS_HOSTS"
    for h in "${PARSED_ENV_HOSTS[@]}"; do
      [[ -n "$h" ]] && ALL_HOSTS+=("$h")
    done
  fi
fi

if [[ ${#EXTRA_HOSTS[@]} -gt 0 ]]; then
  ALL_HOSTS+=("${EXTRA_HOSTS[@]}")
fi

# Deduplicate while preserving order
UNIQUE_HOSTS=()
declare -A SEEN=()
for h in "${ALL_HOSTS[@]}"; do
  h="$(echo "$h" | xargs)"
  [[ -z "$h" ]] && continue
  if [[ -z "${SEEN[$h]+x}" ]]; then
    SEEN[$h]=1
    UNIQUE_HOSTS+=("$h")
  fi
done

mkdir -p "$CERT_DIR"

echo "Generating local TLS certificate with mkcert..."
echo "  CA Root: $(mkcert -CAROOT)"
echo "  Hosts:   ${UNIQUE_HOSTS[*]}"
echo "  Output:  $CERT_FILE, $KEY_FILE"

mkcert -cert-file "$CERT_FILE" -key-file "$KEY_FILE" "${UNIQUE_HOSTS[@]}"
chmod 600 "$KEY_FILE"

if command -v openssl >/dev/null 2>&1; then
  echo ""
  echo "Certificate details:"
  openssl x509 -noout -dates -ext subjectAltName -in "$CERT_FILE" | sed 's/^/  /'
fi

if [[ "$RESTART_SERVICE" == true ]]; then
  echo ""
  echo "Restarting agy-babysitter..."
  (cd "$ROOT_DIR" && npm run restart)
else
  echo ""
  echo "Done. Restart the server to load the new cert (e.g. 'npm run restart' or pass '--restart')."
fi
