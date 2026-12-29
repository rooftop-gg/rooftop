#!/bin/sh
# Rooftop Self-Hosted Server Installer (Linux VPS · Docker Compose + Caddy HTTPS, or --local preview)
# Source: https://github.com/rooftop-gg/rooftop/blob/main/deploy/install-server.sh
# Usage:  curl -fsSL https://rooftop.gg/up | sh
#         curl -fsSL https://rooftop.gg/up | sh -s chat.yourteam.com
#         # Or inspect first:
#         curl -fsSL https://rooftop.gg/up -o install-server.sh && less install-server.sh && sh install-server.sh chat.yourteam.com
set -eu

DOMAIN="${ROOFTOP_DOMAIN:-}"
INSTALL_DIR="${ROOFTOP_DIR:-}"
MEDIA_IP="${ROOFTOP_MEDIA_IP:-}"
VERSION="${ROOFTOP_VERSION:-latest}"
VERSION_EXPLICIT=0
[ -n "${ROOFTOP_VERSION:-}" ] && VERSION_EXPLICIT=1
IMAGE="${ROOFTOP_IMAGE:-}"
LOCAL_MODE=0
LOCAL_PORT="${ROOFTOP_PORT:-4300}"
DRY_RUN=0
NO_IP_PROBE=0

if [ -t 1 ]; then
  C_RESET="$(printf '\033[0m')"
  C_BOLD="$(printf '\033[1m')"
  C_DIM="$(printf '\033[2m')"
  C_GREEN="$(printf '\033[32m')"
  C_YELLOW="$(printf '\033[33m')"
  C_RED="$(printf '\033[31m')"
  C_CYAN="$(printf '\033[36m')"
else
  C_RESET=""
  C_BOLD=""
  C_DIM=""
  C_GREEN=""
  C_YELLOW=""
  C_RED=""
  C_CYAN=""
fi

info()  { printf '%s==>%s %s\n' "$C_CYAN$C_BOLD" "$C_RESET" "$*"; }
ok()    { printf '%s[ok]%s %s\n' "$C_GREEN$C_BOLD" "$C_RESET" "$*"; }
warn()  { printf '%s[!]%s %s\n' "$C_YELLOW$C_BOLD" "$C_RESET" "$*" >&2; }
die()   { printf '%s[error]%s %s\n' "$C_RED$C_BOLD" "$C_RESET" "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Rooftop Self-Hosted Server Installer

Usage:
  curl -fsSL https://rooftop.gg/up | sh
  curl -fsSL https://rooftop.gg/up | sh -s <domain>
  sh install-server.sh [options] [domain]

Options:
  --domain <host>   Public domain pointing to this VPS (e.g. chat.yourteam.com)
  --local           Run locally on http://localhost:<port> without Caddy/HTTPS
  --port <num>      Local HTTP port for --local mode (default: 4300)
  --dir <path>      Install directory (default: ~/rooftop)
  --ip <ipv4>       Public IPv4 for voice behind cloud NAT (skips external IP lookup)
  --no-ip-probe     Skip calling api.ipify.org for NAT/DNS detection
  --version <tag>   Image tag to deploy (default: preserves existing .env pin, or latest)
  --image <ref>     Override container image (default: ghcr.io/rooftop-gg/rooftop:<tag>)
  --dry-run         Write config files only; do not install Docker or start containers
  -h, --help        Show this help
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --domain)
      [ "$#" -ge 2 ] || die "--domain requires a value"
      DOMAIN="$2"
      shift 2
      ;;
    --local)
      LOCAL_MODE=1
      shift
      ;;
    --port)
      [ "$#" -ge 2 ] || die "--port requires a value"
      LOCAL_PORT="$2"
      shift 2
      ;;
    --dir)
      [ "$#" -ge 2 ] || die "--dir requires a value"
      INSTALL_DIR="$2"
      shift 2
      ;;
    --ip)
      [ "$#" -ge 2 ] || die "--ip requires a value"
      MEDIA_IP="$2"
      shift 2
      ;;
    --no-ip-probe)
      NO_IP_PROBE=1
      shift
      ;;
    --version)
      [ "$#" -ge 2 ] || die "--version requires a value"
      VERSION="$2"
      VERSION_EXPLICIT=1
      shift 2
      ;;
    --image)
      [ "$#" -ge 2 ] || die "--image requires a value"
      IMAGE="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    -*)
      die "Unknown option: $1 (run with --help)"
      ;;
    *)
      if [ -z "$DOMAIN" ]; then
        DOMAIN="$1"
      else
        die "Unexpected argument: $1"
      fi
      shift
      ;;
  esac
done

if [ -z "$INSTALL_DIR" ]; then
  if [ -n "${HOME:-}" ]; then
    INSTALL_DIR="$HOME/rooftop"
  else
    INSTALL_DIR="$(pwd)/rooftop"
  fi
fi

clean_domain() {
  printf '%s\n' "$1" \
    | tr '[:upper:]' '[:lower:]' \
    | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' \
          -e 's|^https://||' -e 's|^http://||' -e 's|[/?#].*$||' -e 's|:.*$||' \
          -e 's/^\.*//' -e 's/\.*$//'
}

validate_domain() {
  case "$1" in
    ""|*[!a-z0-9.-]*|*..*|.*|*.) return 1 ;;
  esac
  case "$1" in
    *.*) return 0 ;;
    *)   return 1 ;;
  esac
}

validate_ipv4() {
  printf '%s\n' "$1" | grep -Eq '^[0-9]{1,3}(\.[0-9]{1,3}){3}$'
}

validate_port() {
  case "$1" in
    ""|*[!0-9]*) return 1 ;;
  esac
  [ "$1" -ge 1 ] && [ "$1" -le 65535 ]
}

validate_tag() {
  case "$1" in
    ""|*[!a-zA-Z0-9._-]*) return 1 ;;
    *) return 0 ;;
  esac
}

validate_image() {
  case "$1" in
    ""|*[!a-zA-Z0-9./_:@-]*) return 1 ;;
    *) return 0 ;;
  esac
}

if [ "$LOCAL_MODE" -eq 0 ] && [ -z "$DOMAIN" ]; then
  if [ -r /dev/tty ]; then
    printf '%sYour domain%s (e.g. chat.yourteam.com, or "local"): ' "$C_BOLD" "$C_RESET" >/dev/tty
    IFS= read -r DOMAIN </dev/tty || true
  fi
fi

DOMAIN="$(clean_domain "$DOMAIN")"
if [ "$LOCAL_MODE" -eq 1 ] || [ "$DOMAIN" = "local" ] || [ "$DOMAIN" = "localhost" ] || [ "$DOMAIN" = "127.0.0.1" ]; then
  LOCAL_MODE=1
  if [ -z "$DOMAIN" ] || [ "$DOMAIN" = "local" ]; then
    DOMAIN="localhost"
  fi
else
  validate_domain "$DOMAIN" || die "Please provide a valid domain (e.g. curl -fsSL https://rooftop.gg/up | sh -s chat.yourteam.com) or pass --local."
fi

validate_port "$LOCAL_PORT" || die "Invalid --port: $LOCAL_PORT"
validate_tag "$VERSION" || die "Invalid --version tag: $VERSION"
if [ -n "$IMAGE" ]; then
  validate_image "$IMAGE" || die "Invalid --image reference: $IMAGE"
fi
if [ -n "$MEDIA_IP" ]; then
  validate_ipv4 "$MEDIA_IP" || die "Invalid --ip address: $MEDIA_IP"
fi

if [ -n "$IMAGE" ]; then
  IMAGE_REF="$IMAGE"
else
  IMAGE_REF='ghcr.io/rooftop-gg/rooftop:${ROOFTOP_VERSION:-latest}'
fi
BASE_URL="https://$DOMAIN"
if [ "$LOCAL_MODE" -eq 1 ]; then
  BASE_URL="http://$DOMAIN:$LOCAL_PORT"
fi

SUDO=""
if [ "$(id -u)" -ne 0 ]; then
  if command -v sudo >/dev/null 2>&1; then
    SUDO="sudo"
  fi
fi

# Detect primary non-loopback LAN IPv4 from local routing table (zero network packets).
# In Docker bridge mode, advertising 127.0.0.1 breaks WebRTC ICE because browsers skip loopback
# candidates when a non-loopback NIC exists and Linux drops cross-scope packets to 127.0.0.1.
detect_local_ipv4() {
  _lip=""
  if command -v ip >/dev/null 2>&1; then
    _lip="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src") {print $(i+1); exit}}' || true)"
  fi
  if [ -z "$_lip" ] && command -v route >/dev/null 2>&1 && command -v ipconfig >/dev/null 2>&1; then
    _iface="$(route -n get default 2>/dev/null | awk '/interface:/{print $2; exit}' || true)"
    [ -n "$_iface" ] && _lip="$(ipconfig getifaddr "$_iface" 2>/dev/null || true)"
  fi
  if [ -z "$_lip" ] && command -v hostname >/dev/null 2>&1; then
    _lip="$(hostname -I 2>/dev/null | tr ' ' '\n' | grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' | grep -v '^127\.' | head -n 1 || true)"
  fi
  if [ -n "$_lip" ] && validate_ipv4 "$_lip"; then
    case "$_lip" in 127.*) return 1 ;; esac
    printf '%s\n' "$_lip"
    return 0
  fi
  return 1
}

# Auto-detect NAT VPS (AWS EC2, Oracle Cloud, GCP, Azure, Lightsail) only when --ip is not given and probing is enabled
PUB_IP=""
if [ "$LOCAL_MODE" -eq 0 ] && [ "$DRY_RUN" -eq 0 ] && [ "$NO_IP_PROBE" -eq 0 ] && [ -z "$MEDIA_IP" ] && command -v curl >/dev/null 2>&1; then
  PUB_IP="$(curl -fsS --max-time 3 https://api.ipify.org 2>/dev/null || true)"
  if [ -n "$PUB_IP" ] && validate_ipv4 "$PUB_IP"; then
    LOCAL_IPS=""
    if command -v ip >/dev/null 2>&1; then
      LOCAL_IPS="$(ip -4 -o addr show 2>/dev/null | awk '{print $4}' | cut -d/ -f1 || true)"
    elif command -v hostname >/dev/null 2>&1; then
      LOCAL_IPS="$(hostname -I 2>/dev/null | tr ' ' '\n' || true)"
    fi
    if [ -n "$LOCAL_IPS" ] && ! printf '%s\n' "$LOCAL_IPS" | grep -qx "$PUB_IP"; then
      MEDIA_IP="$PUB_IP"
      ok "Cloud NAT detected: set ROOFTOP_MEDIA_IP=$MEDIA_IP for voice"
    fi
  fi
fi
if [ "$LOCAL_MODE" -eq 1 ] && [ -z "$MEDIA_IP" ]; then
  LAN_IP="$(detect_local_ipv4 || true)"
  if [ -n "$LAN_IP" ]; then
    MEDIA_IP="$LAN_IP"
    ok "Local mode: set ROOFTOP_MEDIA_IP=$MEDIA_IP for WebRTC voice"
  fi
fi

# 1. Write compose + Caddyfile (when public) + .env cleanly into INSTALL_DIR
mkdir -p "$INSTALL_DIR"
ENV_FILE="$INSTALL_DIR/.env"
COMPOSE_FILE="$INSTALL_DIR/docker-compose.yml"
CADDY_FILE="$INSTALL_DIR/Caddyfile"

info "Writing Rooftop configuration in $INSTALL_DIR"

if [ "$LOCAL_MODE" -eq 1 ]; then
  cat >"$COMPOSE_FILE" <<EOF
services:
  rooftop:
    image: ${IMAGE_REF}
    restart: unless-stopped
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
    environment:
      HOST: "0.0.0.0"
      PORT: "4300"
      ROOFTOP_DATA: "/data"
      ROOFTOP_ROLE_ROOMS: "\${ROOFTOP_ROLE_ROOMS:-}"
      ROOFTOP_URL: "${BASE_URL}"
      ROOFTOP_MEDIA_TCP: "7881"
      ROOFTOP_MEDIA_UDP: "7882"
      ROOFTOP_MEDIA_IP: "\${ROOFTOP_MEDIA_IP:-}"
      ROOFTOP_MAIL_URL: "\${ROOFTOP_MAIL_URL:-}"
      ROOFTOP_MAIL_FROM: "\${ROOFTOP_MAIL_FROM:-}"
      ROOFTOP_MAIL_LOG: "\${ROOFTOP_MAIL_LOG:-0}"
      ROOFTOP_ADMIN_KEY: "\${ROOFTOP_ADMIN_KEY:-}"
      ROOFTOP_TRUSTED_PROXIES: "\${ROOFTOP_TRUSTED_PROXIES:-}"
      ROOFTOP_PASSWORD: "\${ROOFTOP_PASSWORD:-}"
      ROOFTOP_AUTH_METHODS: "\${ROOFTOP_AUTH_METHODS:-}"
      ROOFTOP_METRICS_MODE: "\${ROOFTOP_METRICS_MODE:-}"
      ROOFTOP_KLIPY_KEY: "\${ROOFTOP_KLIPY_KEY:-}"
      ROOFTOP_TRANSLATE_URL: "\${ROOFTOP_TRANSLATE_URL:-}"
      ROOFTOP_TRANSLATE_KEY: "\${ROOFTOP_TRANSLATE_KEY:-}"
      ROOFTOP_CLAMD: "\${ROOFTOP_CLAMD:-}"
      ROOFTOP_MEDIA_REGION: "\${ROOFTOP_MEDIA_REGION:-}"
      ROOFTOP_MEDIA_REGION_LABEL: "\${ROOFTOP_MEDIA_REGION_LABEL:-}"
      ROOFTOP_MEDIA_REGIONS: "\${ROOFTOP_MEDIA_REGIONS:-}"
      ROOFTOP_MEDIA_NAMESPACE: "\${ROOFTOP_MEDIA_NAMESPACE:-}"
      ROOFTOP_PLACE_HOSTS: "\${ROOFTOP_PLACE_HOSTS:-}"
      ROOFTOP_PLACE_HOST_SECRET: "\${ROOFTOP_PLACE_HOST_SECRET:-}"
    ports:
      - "127.0.0.1:${LOCAL_PORT}:4300/tcp"
      - "7881:7881/tcp"
      - "7882:7882/udp"
    volumes:
      - rooftop_data:/data

volumes:
  rooftop_data:
EOF
else
  cat >"$COMPOSE_FILE" <<EOF
services:
  rooftop:
    image: ${IMAGE_REF}
    restart: unless-stopped
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
    environment:
      HOST: "0.0.0.0"
      PORT: "4300"
      ROOFTOP_DATA: "/data"
      ROOFTOP_ROLE_ROOMS: "\${ROOFTOP_ROLE_ROOMS:-}"
      ROOFTOP_URL: "https://\${ROOFTOP_DOMAIN:?Set ROOFTOP_DOMAIN in .env}"
      ROOFTOP_MEDIA_TCP: "7881"
      ROOFTOP_MEDIA_UDP: "7882"
      ROOFTOP_MEDIA_IP: "\${ROOFTOP_MEDIA_IP:-}"
      ROOFTOP_MAIL_URL: "\${ROOFTOP_MAIL_URL:-}"
      ROOFTOP_MAIL_FROM: "\${ROOFTOP_MAIL_FROM:-}"
      ROOFTOP_MAIL_LOG: "\${ROOFTOP_MAIL_LOG:-0}"
      ROOFTOP_ADMIN_KEY: "\${ROOFTOP_ADMIN_KEY:-}"
      ROOFTOP_TRUSTED_PROXIES: "\${ROOFTOP_TRUSTED_PROXIES:-}"
      ROOFTOP_PASSWORD: "\${ROOFTOP_PASSWORD:-}"
      ROOFTOP_AUTH_METHODS: "\${ROOFTOP_AUTH_METHODS:-}"
      ROOFTOP_METRICS_MODE: "\${ROOFTOP_METRICS_MODE:-}"
      ROOFTOP_KLIPY_KEY: "\${ROOFTOP_KLIPY_KEY:-}"
      ROOFTOP_TRANSLATE_URL: "\${ROOFTOP_TRANSLATE_URL:-}"
      ROOFTOP_TRANSLATE_KEY: "\${ROOFTOP_TRANSLATE_KEY:-}"
      ROOFTOP_CLAMD: "\${ROOFTOP_CLAMD:-}"
      ROOFTOP_MEDIA_REGION: "\${ROOFTOP_MEDIA_REGION:-}"
      ROOFTOP_MEDIA_REGION_LABEL: "\${ROOFTOP_MEDIA_REGION_LABEL:-}"
      ROOFTOP_MEDIA_REGIONS: "\${ROOFTOP_MEDIA_REGIONS:-}"
      ROOFTOP_MEDIA_NAMESPACE: "\${ROOFTOP_MEDIA_NAMESPACE:-}"
      ROOFTOP_PLACE_HOSTS: "\${ROOFTOP_PLACE_HOSTS:-}"
      ROOFTOP_PLACE_HOST_SECRET: "\${ROOFTOP_PLACE_HOST_SECRET:-}"
    ports:
      - "7881:7881/tcp"
      - "7882:7882/udp"
    volumes:
      - rooftop_data:/data

  caddy:
    image: caddy:2-alpine
    restart: unless-stopped
    cap_drop:
      - ALL
    cap_add:
      - NET_BIND_SERVICE
    security_opt:
      - no-new-privileges:true
    depends_on:
      - rooftop
    environment:
      ROOFTOP_DOMAIN: "\${ROOFTOP_DOMAIN:?Set ROOFTOP_DOMAIN in .env}"
    ports:
      - "80:80/tcp"
      - "443:443/tcp"
      - "443:443/udp"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy_data:/data
      - caddy_config:/config

volumes:
  rooftop_data:
  caddy_data:
  caddy_config:
EOF

  cat >"$CADDY_FILE" <<'EOF'
{
    admin off
}

{$ROOFTOP_DOMAIN} {
    encode zstd gzip
    reverse_proxy rooftop:4300 {
        header_up -CF-Connecting-IP
        header_up -CF-IPCountry
        header_up -X-Country-Code
        header_up X-Forwarded-For {remote_host}
    }
}
EOF
fi

if [ -f "$ENV_FILE" ]; then
  # Preserve user customizations (pinned ROOFTOP_VERSION, SMTP, auth methods, etc.) on upgrade/re-run with zero world-readable window.
  (
    umask 077
    TMP_ENV="$(mktemp "${INSTALL_DIR}/.env.tmp.XXXXXX")"
    if [ "$VERSION_EXPLICIT" -eq 1 ]; then
      grep -v -E '^(ROOFTOP_DOMAIN|ROOFTOP_VERSION)=' "$ENV_FILE" >"$TMP_ENV" || true
    else
      grep -v -E '^ROOFTOP_DOMAIN=' "$ENV_FILE" >"$TMP_ENV" || true
    fi
    if [ -n "$MEDIA_IP" ]; then
      grep -v -E '^ROOFTOP_MEDIA_IP=' "$TMP_ENV" >"${TMP_ENV}.2" || true
      mv "${TMP_ENV}.2" "$TMP_ENV"
    fi
    TMP_OUT="$(mktemp "${INSTALL_DIR}/.env.new.XXXXXX")"
    {
      printf 'ROOFTOP_DOMAIN=%s\n' "$DOMAIN"
      if [ "$VERSION_EXPLICIT" -eq 1 ] && [ "$VERSION" != "latest" ]; then
        printf 'ROOFTOP_VERSION=%s\n' "$VERSION"
      fi
      [ -z "$MEDIA_IP" ] || printf 'ROOFTOP_MEDIA_IP=%s\n' "$MEDIA_IP"
      cat "$TMP_ENV"
    } >"$TMP_OUT"
    rm -f "$TMP_ENV"
    mv "$TMP_OUT" "$ENV_FILE"
  )
else
  GENERATED_ADMIN_KEY=""
  if [ "$DRY_RUN" -eq 0 ]; then
    if command -v openssl >/dev/null 2>&1; then
      GENERATED_ADMIN_KEY="$(openssl rand -base64 24 2>/dev/null | tr '+/' '-_' | tr -d '=' | head -c 24 || true)"
    fi
    if [ -z "$GENERATED_ADMIN_KEY" ] && [ -r /dev/urandom ]; then
      GENERATED_ADMIN_KEY="$(LC_ALL=C tr -dc 'A-Za-z0-9_-' </dev/urandom 2>/dev/null | head -c 24 || true)"
    fi
  fi
  (
    umask 077
    TMP_OUT="$(mktemp "${INSTALL_DIR}/.env.new.XXXXXX")"
    {
      printf 'ROOFTOP_DOMAIN=%s\n' "$DOMAIN"
      [ "$VERSION" = "latest" ] || printf 'ROOFTOP_VERSION=%s\n' "$VERSION"
      [ -z "$MEDIA_IP" ] || printf 'ROOFTOP_MEDIA_IP=%s\n' "$MEDIA_IP"
      [ -z "$GENERATED_ADMIN_KEY" ] || printf 'ROOFTOP_ADMIN_KEY=%s\n' "$GENERATED_ADMIN_KEY"
    } >"$TMP_OUT"
    mv "$TMP_OUT" "$ENV_FILE"
  )
fi
chmod 600 "$ENV_FILE"
ok "Config ready ($ENV_FILE)"

if [ "$DRY_RUN" -eq 1 ]; then
  ok "Dry run complete for $BASE_URL in $INSTALL_DIR"
  exit 0
fi

# 2. Ensure Docker + Compose v2 are installed
if ! command -v docker >/dev/null 2>&1; then
  [ "$(uname -s)" = "Linux" ] || die "Docker is required. Install Docker Desktop and re-run this script."
  [ -n "$SUDO" ] || [ "$(id -u)" -eq 0 ] || die "Docker is not installed and sudo is unavailable. Run as root or install Docker first."
  command -v curl >/dev/null 2>&1 || die "curl is required to install Docker."
  info "Installing Docker..."
  curl -fsSL https://get.docker.com | $SUDO sh
  if command -v systemctl >/dev/null 2>&1; then
    $SUDO systemctl enable --now docker >/dev/null 2>&1 || true
  fi
  ok "Docker installed"
fi

DOCKER="docker"
if ! docker info >/dev/null 2>&1; then
  if [ -n "$SUDO" ] && $SUDO docker info >/dev/null 2>&1; then
    DOCKER="$SUDO docker"
  else
    die "Cannot reach the Docker daemon. Start Docker or run with sudo."
  fi
fi

if ! $DOCKER compose version >/dev/null 2>&1; then
  die "Docker Compose v2 plugin is missing. Install docker-compose-plugin and re-run."
fi

# 3. Pre-flight port check (skip ports already owned by this stack on upgrade)
check_port_free() {
  PROTO="$1"
  PORT_NUM="$2"
  HINT="$3"
  command -v ss >/dev/null 2>&1 || return 0
  EXISTING="$(cd "$INSTALL_DIR" && $DOCKER compose ps -q 2>/dev/null || true)"
  [ -z "$EXISTING" ] || return 0
  if [ "$PROTO" = "tcp" ]; then
    HIT="$(ss -Htlpn "sport = :$PORT_NUM" 2>/dev/null | head -n 1 || true)"
  else
    HIT="$(ss -Hulpn "sport = :$PORT_NUM" 2>/dev/null | head -n 1 || true)"
  fi
  if [ -n "$HIT" ]; then
    die "Port $PORT_NUM/$PROTO is already in use ($HIT). $HINT"
  fi
}

if [ "$LOCAL_MODE" -eq 1 ]; then
  check_port_free tcp "$LOCAL_PORT" "Pass --port <other> or stop the service using port $LOCAL_PORT."
else
  check_port_free tcp 80  "Stop the existing web server or use the manual Nginx/Traefik config at https://rooftop.gg/self-host."
  check_port_free tcp 443 "Stop the existing web server or use the manual Nginx/Traefik config at https://rooftop.gg/self-host."
fi
check_port_free tcp 7881 "Stop the service using port 7881/tcp before starting Rooftop."
check_port_free udp 7882 "Stop the service using port 7882/udp before starting Rooftop."

# 4. Open required firewall ports automatically when running as root (or passwordless sudo) with active UFW
if [ "$LOCAL_MODE" -eq 0 ] && command -v ufw >/dev/null 2>&1; then
  CAN_SUDO_UFW=0
  if [ "$(id -u)" -eq 0 ]; then
    CAN_SUDO_UFW=1
  elif [ -n "$SUDO" ] && sudo -n true >/dev/null 2>&1; then
    CAN_SUDO_UFW=1
  fi
  if [ "$CAN_SUDO_UFW" -eq 1 ]; then
    if $SUDO ufw status 2>/dev/null | grep -q "Status: active"; then
      info "Opening Rooftop ports in UFW (80, 443, 7881/tcp, 7882/udp)"
      $SUDO ufw allow 80/tcp   >/dev/null 2>&1 || true
      $SUDO ufw allow 443/tcp  >/dev/null 2>&1 || true
      $SUDO ufw allow 443/udp  >/dev/null 2>&1 || true
      $SUDO ufw allow 7881/tcp >/dev/null 2>&1 || true
      $SUDO ufw allow 7882/udp >/dev/null 2>&1 || true
      ok "Firewall ports opened"
    fi
  else
    warn "If UFW firewall is active, run: sudo ufw allow 80,443,7881/tcp && sudo ufw allow 443,7882/udp"
  fi
fi

# 5. Optional non-blocking DNS check
if [ "$LOCAL_MODE" -eq 0 ] && [ -n "$PUB_IP" ] && command -v getent >/dev/null 2>&1; then
  DNS_IPS="$(getent ahostsv4 "$DOMAIN" 2>/dev/null | awk '{print $1}' | sort -u || true)"
  if [ -z "$DNS_IPS" ] || ! printf '%s\n' "$DNS_IPS" | grep -qx "$PUB_IP"; then
    warn "DNS for $DOMAIN does not point to $PUB_IP yet. Add an A record ($DOMAIN -> $PUB_IP) so HTTPS activates."
  fi
fi

# 6. Pull (unless local custom image) and start containers
info "Starting Rooftop ($BASE_URL)..."
if [ -z "$IMAGE" ]; then
  (cd "$INSTALL_DIR" && $DOCKER compose pull)
fi
(cd "$INSTALL_DIR" && $DOCKER compose up -d)

# 7. Wait for first-boot #owner= link (or running status), fast-failing if container crashes
OWNER_KEY=""
BOOTED=0
i=0
while [ "$i" -lt 35 ]; do
  STATE="$(cd "$INSTALL_DIR" && $DOCKER compose ps --status exited --status dead -q rooftop 2>/dev/null || true)"
  if [ -n "$STATE" ]; then
    warn "Rooftop container exited during startup. Last logs:"
    (cd "$INSTALL_DIR" && $DOCKER compose logs --no-color --tail=30 rooftop >&2 || true)
    exit 1
  fi
  LOGS="$(cd "$INSTALL_DIR" && $DOCKER compose logs --no-color --tail=120 rooftop 2>&1 || true)"
  if printf '%s\n' "$LOGS" | grep -qF 'Claim ownership using the configured ROOFTOP_ADMIN_KEY'; then
    OWNER_KEY="${GENERATED_ADMIN_KEY:-}"
    if [ -z "$OWNER_KEY" ] && [ -r "$ENV_FILE" ]; then
      OWNER_KEY="$(sed -n 's/^ROOFTOP_ADMIN_KEY=//p' "$ENV_FILE" | head -n 1 | tr -d '\r')"
    fi
    if [ -n "$OWNER_KEY" ]; then
      BOOTED=1
      break
    fi
  fi
  OWNER_KEY="$(printf '%s\n' "$LOGS" | grep -oE '#(owner|admin)=[A-Za-z0-9_-]+' | head -n 1 | sed -E 's/^#(owner|admin)=//' || true)"
  if [ -n "$OWNER_KEY" ]; then
    BOOTED=1
    break
  fi
  if printf '%s\n' "$LOGS" | grep -qE 'Kept in /data|Listening on|https://|http://localhost'; then
    BOOTED=1
    if [ "$i" -ge 3 ]; then
      break
    fi
  fi
  sleep 1
  i=$((i + 1))
done

APP_HOST="${BASE_URL#https://}"
APP_HOST="${APP_HOST#http://}"
printf '\n'
if [ -n "$OWNER_KEY" ]; then
  printf '%sRooftop is live!%s\n\n' "$C_GREEN$C_BOLD" "$C_RESET"
  printf '  %sRooftop app%s : %srooftop://%s/#owner=%s%s\n' "$C_BOLD" "$C_RESET" "$C_CYAN$C_BOLD" "$APP_HOST" "$OWNER_KEY" "$C_RESET"
  printf '  %sBrowser%s     : %s/#owner=%s\n\n' "$C_BOLD" "$C_RESET" "$BASE_URL" "$OWNER_KEY"
  printf 'Click the Rooftop app link to connect this server straight into your sidebar (or open the browser link).\n'
elif [ "$BOOTED" -eq 1 ]; then
  printf '%sRooftop is running!%s\n\n' "$C_GREEN$C_BOLD" "$C_RESET"
  printf '  %sRooftop app%s : %srooftop://%s%s\n' "$C_BOLD" "$C_RESET" "$C_CYAN$C_BOLD" "$APP_HOST" "$C_RESET"
  printf '  %sBrowser%s     : %s\n\n' "$C_BOLD" "$C_RESET" "$BASE_URL"
else
  warn "Rooftop is still starting. Inspect logs with: cd $INSTALL_DIR && docker compose logs -f rooftop"
fi
printf '%sUpdate later: cd %s && docker compose pull && docker compose up -d%s\n' "$C_DIM" "$INSTALL_DIR" "$C_RESET"
