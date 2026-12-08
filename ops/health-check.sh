#!/usr/bin/env bash
# Restart the agent if its snapshot goes stale (>10 min without a successful
# poll cycle). systemd Restart=always covers crashes; this covers hangs.
set -u
SNAP=/home/hatch/workspace/goals/ugig-net-agent/hidden_files/long-tail-agent/data/snapshot.json
if [ ! -f "$SNAP" ]; then
  echo "no snapshot yet"
  exit 0
fi
age=$(( $(date +%s) - $(stat -c %Y "$SNAP") ))
echo "snapshot age: ${age}s"
if [ "$age" -gt 600 ]; then
  echo "snapshot stale, restarting callsheet"
  systemctl restart callsheet.service
fi
