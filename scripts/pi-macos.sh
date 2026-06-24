#!/usr/bin/env bash
set -eo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

usage() {
  cat <<'EOF'
Pi Web macOS launcher

Usage:
  bash scripts/pi-macos.sh web
  bash scripts/pi-macos.sh setup http://<web-mac-ip>:30146/api/workers/runtime-config/<id>
  bash scripts/pi-macos.sh runtime http://<web-mac-ip>:30146
  bash scripts/pi-macos.sh runtime
  bash scripts/pi-macos.sh runtime-ui
  bash scripts/pi-macos.sh local

Examples:
  # On the Mac running the web/control-plane:
  bash scripts/pi-macos.sh web

  # On the Mac running the local runtime:
  bash scripts/pi-macos.sh setup http://192.168.1.26:30146/api/workers/runtime-config/<id>
  bash scripts/pi-macos.sh runtime http://192.168.1.26:30146 --cwd ~/Documents/my-project

  # Single-Mac local runtime:
  bash scripts/pi-macos.sh local

Defaults:
  web      binds to 0.0.0.0:30146 and auto-detects the Mac LAN IP for --public-url.
  runtime  remembers --server/--cwd/--name in ~/.pi-web-macos-runtime.env after first run.
  local    binds to 127.0.0.1:30145.
EOF
}

require_node() {
  if ! command -v node >/dev/null 2>&1; then
    echo "Node.js is required. Install it with Homebrew or from https://nodejs.org/." >&2
    exit 1
  fi
  if ! command -v npm >/dev/null 2>&1; then
    echo "npm is required. It normally ships with Node.js." >&2
    exit 1
  fi
}

ensure_deps() {
  if [ -f "pi-worker-runtime.sh" ] && [ ! -f "package-lock.json" ]; then
    return
  fi
  if [ ! -d node_modules ]; then
    echo "node_modules not found; running npm install..."
    npm install
  fi
}

has_arg() {
  local name="$1"
  shift
  for arg in "$@"; do
    if [ "$arg" = "--$name" ] || [[ "$arg" == "--$name="* ]]; then
      return 0
    fi
  done
  return 1
}

arg_value() {
  local name="$1"
  shift
  local prev=""
  for arg in "$@"; do
    if [[ "$arg" == "--$name="* ]]; then
      echo "${arg#--$name=}"
      return 0
    fi
    if [ "$prev" = "--$name" ]; then
      echo "$arg"
      return 0
    fi
    prev="$arg"
  done
  return 1
}

detect_lan_ip() {
  local iface ip
  iface="$(route get default 2>/dev/null | awk '/interface:/{print $2; exit}')"
  if [ -n "${iface:-}" ]; then
    ip="$(ipconfig getifaddr "$iface" 2>/dev/null || true)"
    if [ -n "${ip:-}" ]; then
      echo "$ip"
      return 0
    fi
  fi
  for candidate in en0 en1; do
    ip="$(ipconfig getifaddr "$candidate" 2>/dev/null || true)"
    if [ -n "${ip:-}" ]; then
      echo "$ip"
      return 0
    fi
  done
  echo "127.0.0.1"
}

quote_env_value() {
  local value="${1//\'/\'\\\'\'}"
  printf "'%s'" "$value"
}

prompt_value() {
  local label="$1"
  local default_value="$2"
  local value=""
  if [ -t 0 ]; then
    read -r -p "$label [$default_value]: " value
    echo "${value:-$default_value}"
  else
    echo "$default_value"
  fi
}

RUNTIME_CONFIG="${PI_MACOS_RUNTIME_CONFIG:-$HOME/.pi-web-macos-runtime.env}"

mode="${1:-}"
if [ -z "$mode" ] || [ "$mode" = "-h" ] || [ "$mode" = "--help" ]; then
  usage
  exit 0
fi
shift || true

require_node
ensure_deps

case "$mode" in
  web)
    args=("$@")
    if ! has_arg host "${args[@]}"; then
      args=(--host 0.0.0.0 "${args[@]}")
    fi
    if ! has_arg port "${args[@]}"; then
      args=(--port 30146 "${args[@]}")
    fi
    if ! has_arg public-url "${args[@]}"; then
      port="$(arg_value port "${args[@]}" || echo 30146)"
      lan_ip="$(detect_lan_ip)"
      args=(--public-url "http://$lan_ip:$port" "${args[@]}")
    fi
    exec npm run pi:web -- "${args[@]}"
    ;;
  setup)
    setup_url="${1:-}"
    if [ -z "$setup_url" ]; then
      echo "Setup URL is required." >&2
      echo "Run: bash scripts/pi-macos.sh setup http://<web-mac-ip>:30146/api/workers/runtime-config/<id>" >&2
      exit 1
    fi
    shift || true
    eval "$(
      SETUP_URL="$setup_url" node <<'NODE'
const url = process.env.SETUP_URL;
function quote(value) {
  return JSON.stringify(String(value ?? ""));
}
const res = await fetch(url);
const data = await res.json().catch(() => ({}));
if (!res.ok) {
  console.error(data.error || `Setup request failed with HTTP ${res.status}`);
  process.exit(1);
}
console.log(`SETUP_SERVER=${quote(data.serverUrl)}`);
console.log(`SETUP_TOKEN=${quote(data.token)}`);
NODE
    )"
    setup_args=("$@")
    if [ -f "$RUNTIME_CONFIG" ]; then
      # shellcheck disable=SC1090
      source "$RUNTIME_CONFIG"
    fi
    if ! has_arg cwd "${setup_args[@]}"; then
      default_cwd="${PI_WORKER_CWD:-$HOME/Documents/project}"
      setup_cwd="$(prompt_value "Runtime workspace path" "$default_cwd")"
      setup_args=(--cwd "$setup_cwd" "${setup_args[@]}")
    fi
    if ! has_arg name "${setup_args[@]}"; then
      default_name="${PI_WORKER_NAME:-$(hostname -s 2>/dev/null || echo MacRuntimeWorker)}"
      setup_name="$(prompt_value "Worker name" "$default_name")"
      setup_args=(--name "$setup_name" "${setup_args[@]}")
    fi
    exec "$0" runtime "$SETUP_SERVER" --token "$SETUP_TOKEN" "${setup_args[@]}"
    ;;
  runtime|remote|worker)
    args=("$@")
    if [ "${args[0]:-}" != "" ] && [[ "${args[0]}" != --* ]]; then
      args=(--server "${args[0]}" "${args[@]:1}")
    fi
    if [ -f "$RUNTIME_CONFIG" ]; then
      # shellcheck disable=SC1090
      source "$RUNTIME_CONFIG"
    fi
    if ! has_arg server "${args[@]}" && [ -n "${PI_WORKER_SERVER:-}" ]; then
      args=(--server "$PI_WORKER_SERVER" "${args[@]}")
    fi
    if ! has_arg server "${args[@]}"; then
      echo "No saved runtime config found. Opening the local runtime setup page..."
      exec node scripts/runtime-setup-page.mjs "${args[@]}"
    fi
    if ! has_arg cwd "${args[@]}" && [ -n "${PI_WORKER_CWD:-}" ]; then
      args=(--cwd "$PI_WORKER_CWD" "${args[@]}")
    fi
    if ! has_arg workspaces "${args[@]}" && [ -n "${PI_WORKER_WORKSPACES:-}" ]; then
      args=(--workspaces "$PI_WORKER_WORKSPACES" "${args[@]}")
    fi
    if ! has_arg name "${args[@]}" && [ -n "${PI_WORKER_NAME:-}" ]; then
      args=(--name "$PI_WORKER_NAME" "${args[@]}")
    fi
    if ! has_arg default-agent "${args[@]}" && [ -n "${PI_WORKER_DEFAULT_AGENT:-}" ]; then
      args=(--default-agent "$PI_WORKER_DEFAULT_AGENT" "${args[@]}")
    fi
    if ! has_arg agent-capabilities "${args[@]}" && [ -n "${PI_WORKER_AGENT_CAPABILITIES:-}" ]; then
      args=(--agent-capabilities "$PI_WORKER_AGENT_CAPABILITIES" "${args[@]}")
    fi
    if ! has_arg cwd "${args[@]}"; then
      args=(--cwd "$PWD" "${args[@]}")
    fi
    if ! has_arg name "${args[@]}"; then
      args=(--name "$(hostname -s 2>/dev/null || echo MacRuntimeWorker)" "${args[@]}")
    fi
    if ! has_arg server "${args[@]}"; then
      echo "Runtime server URL is required the first time." >&2
      echo "Run again in an interactive terminal and enter the Web server URL." >&2
      echo "You can also open pi-web Workers, click Create setup link, then run the generated command:" >&2
      echo "  bash scripts/pi-macos.sh setup http://<web-mac-ip>:30146/api/workers/runtime-config/<id>" >&2
      echo "" >&2
      echo "Or connect directly once:" >&2
      echo "  bash scripts/pi-macos.sh runtime http://<web-mac-ip>:30146" >&2
      exit 1
    fi

    mkdir -p "$(dirname "$RUNTIME_CONFIG")"
    {
      echo "PI_WORKER_SERVER=$(quote_env_value "$(arg_value server "${args[@]}")")"
      echo "PI_WORKER_CWD=$(quote_env_value "$(arg_value cwd "${args[@]}")")"
      if has_arg workspaces "${args[@]}"; then
        echo "PI_WORKER_WORKSPACES=$(quote_env_value "$(arg_value workspaces "${args[@]}")")"
      fi
      echo "PI_WORKER_NAME=$(quote_env_value "$(arg_value name "${args[@]}")")"
      if has_arg default-agent "${args[@]}"; then
        echo "PI_WORKER_DEFAULT_AGENT=$(quote_env_value "$(arg_value default-agent "${args[@]}")")"
      fi
      if has_arg agent-capabilities "${args[@]}"; then
        echo "PI_WORKER_AGENT_CAPABILITIES=$(quote_env_value "$(arg_value agent-capabilities "${args[@]}")")"
      fi
    } > "$RUNTIME_CONFIG"
    if [ -f "pi-worker-runtime.sh" ]; then
      exec ./pi-worker-runtime.sh "${args[@]}"
    fi
    exec npm run pi:remote -- "${args[@]}"
    ;;
  runtime-ui|runtime-page|runtime-setup)
    exec node scripts/runtime-setup-page.mjs "$@"
    ;;
  local)
    args=("$@")
    if ! has_arg host "${args[@]}"; then
      args=(--host 127.0.0.1 "${args[@]}")
    fi
    if ! has_arg port "${args[@]}"; then
      args=(--port 30145 "${args[@]}")
    fi
    exec npm run pi:local -- "${args[@]}"
    ;;
  *)
    echo "Unknown mode: $mode" >&2
    usage
    exit 1
    ;;
esac
