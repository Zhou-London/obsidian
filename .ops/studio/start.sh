#!/usr/bin/env bash
set -euo pipefail

STUDIO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VAULT_ROOT="${VAULT_ROOT:-$(cd "$STUDIO_DIR/../.." && pwd)}"

if [[ -s "${HOME}/.nvm/nvm.sh" ]]; then
  export NVM_DIR="${HOME}/.nvm"
  # shellcheck disable=SC1091
  . "${NVM_DIR}/nvm.sh"
fi

export STUDIO_HOST="${STUDIO_HOST:-127.0.0.1}"
export STUDIO_PORT="${STUDIO_PORT:-4450}"
export VAULT_ROOT="${VAULT_ROOT}"
export STUDIO_WEB_DIST="${STUDIO_WEB_DIST:-${STUDIO_DIR}/web/dist}"
export SSH_CONNECTION="${SSH_CONNECTION:-1}"

FORCE_BUILD=0
for arg in "$@"; do
  if [[ "$arg" == "--build" ]]; then
    FORCE_BUILD=1
  fi
done

if [[ "$FORCE_BUILD" == "1" || ! -f "${STUDIO_DIR}/server/dist/server/src/index.js" ]]; then
  echo "[studio] Building server..."
  (cd "${STUDIO_DIR}/server" && pnpm run build)
fi

if [[ "$FORCE_BUILD" == "1" && -f "${STUDIO_DIR}/web/package.json" ]]; then
  echo "[studio] Building web frontend..."
  (cd "${STUDIO_DIR}/web" && pnpm run build)
fi

if [[ ! -f "${STUDIO_DIR}/web/dist/index.html" ]]; then
  echo "[studio] Note: web/dist not built yet (run 'pnpm run build' in .ops/studio/web or pass --build). Serving API + MCP + WS."
fi

echo "[studio] Starting Vault Study Studio on http://${STUDIO_HOST}:${STUDIO_PORT}"
exec node "${STUDIO_DIR}/server/dist/server/src/index.js"
