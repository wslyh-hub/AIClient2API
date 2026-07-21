#!/usr/bin/env bash
set -euo pipefail
IFS=$'\n\t'

# Deploy AIClient2API on Debian with Docker.
#
# Defaults:
#   - Persistent data: /opt/aiclient2api
#   - Container name: aiclient2api
#   - Ports bind to 127.0.0.1 for reverse-proxy deployments
#   - Linux host alias enabled: host.docker.internal -> host-gateway
#
# Examples:
#   sudo bash deploy-aiclient2api-debian.sh
#   BIND_ADDR=0.0.0.0 sudo bash deploy-aiclient2api-debian.sh
#   BASE_DIR=/data/aiclient2api sudo bash deploy-aiclient2api-debian.sh

readonly SCRIPT_NAME="$(basename "${BASH_SOURCE[0]}")"

CONTAINER_NAME="${CONTAINER_NAME:-aiclient2api}"
IMAGE="${IMAGE:-justlikemaki/aiclient-2-api:latest}"
BASE_DIR="${BASE_DIR:-/opt/aiclient2api}"
BIND_ADDR="${BIND_ADDR:-127.0.0.1}"
HOST_PROXY_PORT="${HOST_PROXY_PORT:-7890}"
INSTALL_DOCKER="${INSTALL_DOCKER:-false}"

CONFIG_DIR="${BASE_DIR}/configs"
PLUGIN_DIR="${BASE_DIR}/plugins"

usage() {
  cat <<EOF
Usage: sudo bash ${SCRIPT_NAME}

Environment overrides:
  CONTAINER_NAME      Container name. Default: aiclient2api
  IMAGE               Docker image. Default: justlikemaki/aiclient-2-api:latest
  BASE_DIR            Persistent data directory. Default: /opt/aiclient2api
  BIND_ADDR           Port bind address. Default: 127.0.0.1
                      Use 0.0.0.0 only if you want direct public access.
  HOST_PROXY_PORT     Host proxy port shown in output. Default: 7890
  INSTALL_DOCKER      If true, install Docker with get.docker.com when missing.

Examples:
  sudo bash ${SCRIPT_NAME}
  BIND_ADDR=0.0.0.0 sudo bash ${SCRIPT_NAME}
  BASE_DIR=/data/aiclient2api HOST_PROXY_PORT=7890 sudo bash ${SCRIPT_NAME}
EOF
}

die() {
  echo "ERROR: $*" >&2
  exit 1
}

log() {
  echo "[INFO] $*" >&2
}

require_root_or_sudo() {
  if [[ "$(id -u)" -ne 0 ]] && ! command -v sudo >/dev/null 2>&1; then
    die "Run as root, or install sudo and run with a sudo-capable user."
  fi
}

run_as_root() {
  if [[ "$(id -u)" -eq 0 ]]; then
    "$@"
  else
    sudo "$@"
  fi
}

validate_bind_addr() {
  case "${BIND_ADDR}" in
    127.0.0.1|0.0.0.0)
      ;;
    *)
      die "Unsupported BIND_ADDR: ${BIND_ADDR}. Use 127.0.0.1 or 0.0.0.0."
      ;;
  esac
}

install_docker_if_requested() {
  if command -v docker >/dev/null 2>&1; then
    return 0
  fi

  if [[ "${INSTALL_DOCKER}" != "true" ]]; then
    die "Docker is not installed. Install it first, or rerun with INSTALL_DOCKER=true."
  fi

  log "Installing Docker with get.docker.com..."
  if ! command -v curl >/dev/null 2>&1; then
    run_as_root apt-get update
    run_as_root apt-get install -y curl ca-certificates
  fi

  curl -fsSL https://get.docker.com | run_as_root sh
  run_as_root systemctl enable docker
  run_as_root systemctl start docker
}

docker_cmd() {
  if docker info >/dev/null 2>&1; then
    docker "$@"
  else
    run_as_root docker "$@"
  fi
}

prepare_directories() {
  log "Creating persistent directories..."
  run_as_root mkdir -p "${CONFIG_DIR}" "${PLUGIN_DIR}"
}

deploy_container() {
  log "Pulling image: ${IMAGE}"
  docker_cmd pull "${IMAGE}"

  if docker_cmd ps -a --format '{{.Names}}' | grep -Fxq "${CONTAINER_NAME}"; then
    log "Removing existing container: ${CONTAINER_NAME}"
    docker_cmd rm -f "${CONTAINER_NAME}"
  fi

  log "Starting container: ${CONTAINER_NAME}"
  docker_cmd run -d \
    --name "${CONTAINER_NAME}" \
    --restart=always \
    --add-host=host.docker.internal:host-gateway \
    -p "${BIND_ADDR}:3000:3000" \
    -p "${BIND_ADDR}:8085-8086:8085-8086" \
    -p "${BIND_ADDR}:1455:1455" \
    -p "${BIND_ADDR}:56121:56121" \
    -p "${BIND_ADDR}:19876-19880:19876-19880" \
    -v "${CONFIG_DIR}:/app/configs" \
    -v "${PLUGIN_DIR}:/app/src/plugins-user" \
    "${IMAGE}"
}

print_summary() {
  echo
  echo "AIClient2API deployment complete."
  echo "Container: ${CONTAINER_NAME}"
  echo "Image: ${IMAGE}"
  echo "Data dir: ${BASE_DIR}"
  echo "Config dir: ${CONFIG_DIR}"
  echo "Plugin dir: ${PLUGIN_DIR}"
  echo "Bind address: ${BIND_ADDR}"
  echo
  echo "Open:"
  if [[ "${BIND_ADDR}" == "127.0.0.1" ]]; then
    echo "  http://127.0.0.1:3000"
    echo "Use Nginx/Caddy on this server, or SSH tunnel from your local machine:"
    echo "  ssh -L 3000:127.0.0.1:3000 user@server"
  else
    echo "  http://<server-ip>:3000"
  fi
  echo
  echo "Default admin password:"
  echo "  admin123"
  echo
  echo "For a host proxy on port ${HOST_PROXY_PORT}, set AIClient2API proxy URL to:"
  echo "  http://host.docker.internal:${HOST_PROXY_PORT}"
  echo "or:"
  echo "  socks5://host.docker.internal:${HOST_PROXY_PORT}"
  echo
  echo "Host proxy requirement:"
  echo "  The proxy on Debian must listen beyond 127.0.0.1, for example 0.0.0.0:${HOST_PROXY_PORT},"
  echo "  and firewall rules must allow the Docker bridge network to reach it."
  echo
  echo "Useful commands:"
  echo "  docker ps --filter name=${CONTAINER_NAME}"
  echo "  docker logs -f ${CONTAINER_NAME}"
  echo "  docker exec ${CONTAINER_NAME} getent hosts host.docker.internal"
}

main() {
  if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
    usage
    exit 0
  fi

  require_root_or_sudo
  validate_bind_addr
  install_docker_if_requested
  prepare_directories
  deploy_container
  print_summary
}

main "$@"
