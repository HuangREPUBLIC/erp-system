#!/usr/bin/env bash
#
# 在【服务器上】跑的部署脚本：备份库 → 更新代码 → 装依赖 → 重启 → 健康检查。
# 任何一步失败就停下；服务起不来会自动把代码回滚到部署前的 commit。做法跟报销系统一致。
#
#   用法（在服务器上，仓库目录里执行）：
#     ./scripts/deploy.sh                      # 从 origin 拉（需要能连上 GitHub）
#     ./scripts/deploy.sh /tmp/erp.bundle      # 从 git bundle 拉（服务器连不上 GitHub 时用）
#
#   本机打 bundle：git bundle create /tmp/erp.bundle <服务器当前commit>..main && scp /tmp/erp.bundle daka-prod:/tmp/
#
set -euo pipefail

BUNDLE="${1:-}"
SERVICE="erp"

cd "$(dirname "$0")/.."
PORT="$(grep -E '^PORT=' .env 2>/dev/null | cut -d= -f2 | tr -d '\r' || true)"
HEALTH_URL="http://localhost:${PORT:-3003}/api/health"
DATA_DIR="$(grep -E '^DATA_DIR=' .env 2>/dev/null | cut -d= -f2 | tr -d '\r' || true)"
DB="${DATA_DIR:-$(pwd)/data}/erp.db"

echo "▸ 当前版本：$(git log --oneline -1)"
OLD_REV="$(git rev-parse HEAD)"

BACKUP="$(./scripts/backup.sh)"

if [ -n "$BUNDLE" ]; then
  echo "▸ 从 bundle 更新：$BUNDLE"
  git bundle verify "$BUNDLE" >/dev/null
  git pull --ff-only "$BUNDLE" main
else
  echo "▸ 从 origin 更新"
  git pull --ff-only origin main
fi
NEW_REV="$(git rev-parse HEAD)"
if [ "$OLD_REV" = "$NEW_REV" ]; then
  echo "▸ 代码没有变化，跳过"
  exit 0
fi
echo "▸ 新版本：$(git log --oneline -1)"

npm install --omit=dev
systemctl restart "$SERVICE"

echo -n "▸ 健康检查 "
for _ in $(seq 1 15); do
  if curl -sf -o /dev/null --max-time 3 "$HEALTH_URL"; then
    echo "✓"
    echo "✓ 部署完成：${OLD_REV:0:7} → ${NEW_REV:0:7}"
    echo "  代码回滚：git reset --hard $OLD_REV && npm install --omit=dev && systemctl restart $SERVICE"
    [ -n "$BACKUP" ] && echo "  数据回滚：systemctl stop $SERVICE && gunzip -c $BACKUP > $DB && rm -f $DB-wal $DB-shm && systemctl start $SERVICE"
    exit 0
  fi
  echo -n "."
  sleep 2
done

echo " ✗"
echo "✗ 服务起不来，自动把代码回滚到 ${OLD_REV:0:7}" >&2
git reset --hard "$OLD_REV"
npm install --omit=dev
systemctl restart "$SERVICE"
echo "  排查：journalctl -u $SERVICE -n 50 --no-pager" >&2
exit 1
