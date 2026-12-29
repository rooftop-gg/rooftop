#!/bin/sh
# Linux kernel sysctl tuning for Rooftop media servers: 16 MB UDP socket buffers for 1440p60/4K WebRTC SFU bursts and BBR + fq pacing.
set -eu

if [ "$(uname -s)" != "Linux" ]; then
  echo "tune-os-network.sh: Linux only." >&2
  exit 1
fi

CONF="/etc/sysctl.d/99-rooftop-media.conf"
cat > "$CONF" <<'EOF'
# Rooftop WebRTC SFU & signalling network tuning
net.core.rmem_max = 16777216
net.core.wmem_max = 16777216
net.core.rmem_default = 1048576
net.core.wmem_default = 1048576
net.core.optmem_max = 65536
net.core.netdev_max_backlog = 10000
net.core.default_qdisc = fq
net.ipv4.tcp_congestion_control = bbr
EOF

modprobe tcp_bbr 2>/dev/null || true
sysctl --system >/dev/null
sysctl net.core.rmem_max net.core.wmem_max net.core.netdev_max_backlog net.ipv4.tcp_congestion_control
