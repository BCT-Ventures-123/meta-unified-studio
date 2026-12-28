#!/bin/bash
# Runs ON the Google Cloud server (sent there by deploy-gcp.ps1). Keeps .env and all data.
set -euo pipefail
cd /opt/meta-studio
tar -czf /root/code-prev.tgz server.js lib public package.json package-lock.json 2>/dev/null || tar -czf /root/code-prev.tgz server.js lib public package.json
tar -xzf /home/deploy/code.tgz -C /opt/meta-studio
chown -R studio:studio /opt/meta-studio
rm -f /home/deploy/code.tgz
LOCK_SUM=$(sha256sum package-lock.json | awk '{print $1}')
PREV_SUM=$(cat .npm-lock.sha256 2>/dev/null || true)
if [ ! -d node_modules ] || [ "$LOCK_SUM" != "$PREV_SUM" ]; then
  npm ci --omit=dev --no-audit --no-fund
  echo "$LOCK_SUM" > .npm-lock.sha256
  chown -R studio:studio /opt/meta-studio
fi
systemctl restart meta-studio
for i in $(seq 1 15); do
  sleep 2
  if curl -fsS -m 5 http://127.0.0.1:3000/api/health >/dev/null 2>&1; then echo DEPLOYED; exit 0; fi
done
tar -xzf /root/code-prev.tgz -C /opt/meta-studio
chown -R studio:studio /opt/meta-studio
systemctl restart meta-studio
echo ROLLED-BACK
exit 1
