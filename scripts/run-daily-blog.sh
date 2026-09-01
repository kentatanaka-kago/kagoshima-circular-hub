#!/bin/bash
# Wrapper invoked by launchd (com.kagoshima-circular-hub.blog, 06:00 JST).
# Sets up PATH (launchd has a minimal env), loads .env.local implicitly via
# daily-blog.ts, and logs output.
#
# 毎回 logs/daily-blog.log に1行残すので、「note下書きが作られていない」ときに
# ジョブ自体が動いていないのか、動いて失敗したのかを後から切り分けられる。
set -uo pipefail

cd "$(dirname "$0")/.."
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

mkdir -p logs
HEARTBEAT="logs/daily-blog.log"
log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*" | tee -a "$HEARTBEAT"; }

stamp=$(date +%Y%m%d-%H%M%S)
log "daily-blog.ts 開始"
npx tsx scripts/daily-blog.ts "$@" 2>&1 | tee "logs/daily-blog-${stamp}.log"
status=${PIPESTATUS[0]}
if [ "$status" -eq 0 ]; then
  log "daily-blog.ts 完了 (log: logs/daily-blog-${stamp}.log)"
else
  log "ERROR: daily-blog.ts が exit $status で終了 (log: logs/daily-blog-${stamp}.log)"
fi

tail -n 2000 "$HEARTBEAT" > "$HEARTBEAT.tmp" && mv "$HEARTBEAT.tmp" "$HEARTBEAT"
find logs -name 'daily-blog-*.log' -mtime +30 -delete 2>/dev/null || true

exit "$status"
