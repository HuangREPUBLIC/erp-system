#!/usr/bin/env bash
#
# 备份 ERP 库：SQLite 的 VACUUM INTO 做一致性快照（服务在跑也安全）→ gzip → 删 14 天前的。
# 每天由 erp-backup.timer 跑一次；deploy.sh 部署前也会调它。最后一行输出备份文件路径（没有库时为空）。
#
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-/root/backups}"
cd "$(dirname "$0")/.."
DATA_DIR="$(grep -E '^DATA_DIR=' .env 2>/dev/null | cut -d= -f2 | tr -d '\r' || true)"
DB="${DATA_DIR:-$(pwd)/data}/erp.db"

if [ ! -f "$DB" ]; then
  echo "▸ 还没有数据库（首次部署），跳过备份" >&2
  echo ""
  exit 0
fi

mkdir -p "$BACKUP_DIR"
OUT="$BACKUP_DIR/erp-$(date +%Y%m%d-%H%M%S).db"
node -e 'const {DatabaseSync}=require("node:sqlite");const d=new DatabaseSync(process.argv[1]);d.exec("VACUUM INTO \x27"+process.argv[2].replace(/\x27/g,"\x27\x27")+"\x27");d.close()' "$DB" "$OUT"
gzip "$OUT"
find "$BACKUP_DIR" -name 'erp-*.db.gz' -mtime +14 -delete
echo "▸ 已备份 $(du -h "$OUT.gz" | cut -f1)" >&2
echo "$OUT.gz"
