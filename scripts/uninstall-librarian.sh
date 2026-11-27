#!/usr/bin/env bash
# Stop and disable the memory-librarian daemon. Run once: sudo bash scripts/uninstall-librarian.sh
# Deliberately KEEPS /opt/pi-memory (stores, daemon files), the memory_agent user and the pi-memory group,
# so the stores stay readable for migration. Full removal is a separate manual step (see the end of this file).
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "run with sudo" >&2; exit 1; }
systemctl stop pi-memory.service 2>/dev/null || true
systemctl disable pi-memory.service 2>/dev/null || true
rm -f /etc/systemd/system/pi-memory.service
systemctl daemon-reload
systemctl reset-failed pi-memory.service 2>/dev/null || true
echo "pi-memory service stopped, disabled and unlinked. /opt/pi-memory, user memory_agent and group pi-memory kept."
# Full removal later, once all stores are migrated:
#   sudo userdel memory_agent; sudo groupdel pi-memory; sudo rm -rf /opt/pi-memory
