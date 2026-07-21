#!/usr/bin/env bash
set -euo pipefail

# AIClient2API source-build Docker deployment script for Linux servers.
#
# Default mode is SSH-tunnel friendly:
#   - Service binds to 127.0.0.1 on the remote server.
#   - Access it from your local machine with:
#       ssh -L 3000:127.0.0.1:3000 user@server
#
# Source mode:
#   1. Run this script inside a cloned AIClient2API repository; or
#   2. Provide GIT_URL and let the script clone/update the repository:
#       GIT_URL=https://github.com/justlovemaki/AIClient-2-API.git ./deploy-aiclient2api-docker.sh
#
# Public mode:
#   BIND_ADDR=0.0.0.0 ./deploy-aiclient2api-docker.sh

CONTAINER_NAME="${CONTAINER_NAME:-aiclient2api}"
IMAGE="${IMAGE:-aiclient2api:local}"
BASE_DIR="${BASE_DIR:-$HOME/aiclient2api}"
BIND_ADDR="${BIND_ADDR:-127.0.0.1}"
SOURCE_DIR="${SOURCE_DIR:-}"
GIT_URL="${GIT_URL:-}"
GIT_REF="${GIT_REF:-}"
SKIP_GIT_PULL="${SKIP_GIT_PULL:-false}"
NO_CACHE="${NO_CACHE:-false}"

CONFIG_DIR="$BASE_DIR/configs"
PLUGIN_DIR="$BASE_DIR/plugins"
DEFAULT_SOURCE_DIR="$BASE_DIR/source"

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker is not installed. Install it first:"
  echo "  curl -fsSL https://get.docker.com | sudo sh"
  echo "  sudo systemctl enable docker && sudo systemctl start docker"
  exit 1
fi

if docker info >/dev/null 2>&1; then
  DOCKER=(docker)
elif command -v sudo >/dev/null 2>&1 && sudo docker info >/dev/null 2>&1; then
  DOCKER=(sudo docker)
else
  echo "Docker is installed but not available to this user."
  echo "Try: sudo usermod -aG docker \$USER, then log out and log in again."
  exit 1
fi

if [[ -z "$SOURCE_DIR" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  if [[ -f "$SCRIPT_DIR/Dockerfile" ]]; then
    SOURCE_DIR="$SCRIPT_DIR"
  elif [[ -n "$GIT_URL" ]]; then
    SOURCE_DIR="$DEFAULT_SOURCE_DIR"
  else
    echo "Cannot find Dockerfile next to this script and GIT_URL is not set."
    echo "Run this script inside the cloned AIClient2API repository, or use:"
    echo "  GIT_URL=https://github.com/justlovemaki/AIClient-2-API.git $0"
    exit 1
  fi
fi

if [[ -n "$GIT_URL" ]]; then
  if ! command -v git >/dev/null 2>&1; then
    echo "git is required when GIT_URL is set."
    exit 1
  fi

  if [[ -d "$SOURCE_DIR/.git" ]]; then
    echo "Updating source repository: $SOURCE_DIR"
    git -C "$SOURCE_DIR" fetch --all --prune
  else
    echo "Cloning source repository: $GIT_URL"
    mkdir -p "$(dirname "$SOURCE_DIR")"
    git clone "$GIT_URL" "$SOURCE_DIR"
  fi

  if [[ -n "$GIT_REF" ]]; then
    git -C "$SOURCE_DIR" checkout "$GIT_REF"
  fi
fi

if [[ "$SKIP_GIT_PULL" != "true" && -d "$SOURCE_DIR/.git" ]]; then
  echo "Pulling latest source changes in: $SOURCE_DIR"
  git -C "$SOURCE_DIR" pull --ff-only || {
    echo "git pull failed. If this checkout intentionally has local changes, rerun with SKIP_GIT_PULL=true."
    exit 1
  }
fi

if [[ ! -f "$SOURCE_DIR/Dockerfile" ]]; then
  echo "Dockerfile not found in source directory: $SOURCE_DIR"
  exit 1
fi

mkdir -p "$CONFIG_DIR" "$PLUGIN_DIR"

echo "Building image from source: $SOURCE_DIR"
if [[ "$NO_CACHE" == "true" ]]; then
  "${DOCKER[@]}" build --no-cache -t "$IMAGE" "$SOURCE_DIR"
else
  "${DOCKER[@]}" build -t "$IMAGE" "$SOURCE_DIR"
fi

if "${DOCKER[@]}" ps -a --format '{{.Names}}' | grep -Fxq "$CONTAINER_NAME"; then
  echo "Removing existing container: $CONTAINER_NAME"
  "${DOCKER[@]}" rm -f "$CONTAINER_NAME"
fi

echo "Starting container: $CONTAINER_NAME"
"${DOCKER[@]}" run -d \
  --name "$CONTAINER_NAME" \
  --restart=always \
  -p "$BIND_ADDR:3000:3000" \
  -p "$BIND_ADDR:8085-8086:8085-8086" \
  -p "$BIND_ADDR:1455:1455" \
  -p "$BIND_ADDR:56121:56121" \
  -p "$BIND_ADDR:19876-19880:19876-19880" \
  -v "$CONFIG_DIR:/app/configs" \
  -v "$PLUGIN_DIR:/app/src/plugins-user" \
  "$IMAGE"

echo
echo "AIClient2API is running."
echo "Container: $CONTAINER_NAME"
echo "Image: $IMAGE"
echo "Source dir: $SOURCE_DIR"
echo "Config dir: $CONFIG_DIR"
echo "Plugin dir: $PLUGIN_DIR"
echo "Bind address: $BIND_ADDR"
echo
if [ "$BIND_ADDR" = "127.0.0.1" ]; then
  echo "Open an SSH tunnel from your local machine:"
  echo "  ssh -L 3000:127.0.0.1:3000 user@server"
  echo
  echo "Then visit:"
  echo "  http://localhost:3000"
else
  echo "Visit:"
  echo "  http://<server-ip>:3000"
fi
echo
echo "Default admin password: admin123"
echo
echo "Logs:"
echo "  ${DOCKER[*]} logs -f $CONTAINER_NAME"
