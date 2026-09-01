#!/bin/bash
# Wrapper invoked by launchd every 5 minutes (com.kagoshima-circular-hub.note-queue).
# Cheaply checks the queue via Supabase REST first so we don't pay the
# npx/tsx/Playwright startup cost when nothing is requested.
#
# Every invocation appends one line to logs/note-queue.log, so "動いているのに
# 何も起きない" と "そもそも動いていない" を後から区別できる。
set -uo pipefail

cd "$(dirname "$0")/.."
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

mkdir -p logs
HEARTBEAT="logs/note-queue.log"
log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*" | tee -a "$HEARTBEAT"; }

# .env.local から値を取り出す。見つからなくてもここで落ちない（set -e を使わず、
# 呼び出し側でメッセージを出す）。前後のクォートと CR は剥がす。
read_env() {
  local key="$1" line
  line=$(grep -m1 "^${key}=" .env.local 2>/dev/null || true)
  [ -n "$line" ] || return 0
  line="${line#*=}"
  line="${line%$'\r'}"
  line="${line#\"}"; line="${line%\"}"
  line="${line#\'}"; line="${line%\'}"
  printf '%s' "$line"
}

if [ ! -f .env.local ]; then
  log "ERROR: .env.local が見つかりません（$(pwd)）"
  exit 1
fi

SUPABASE_URL=$(read_env NEXT_PUBLIC_SUPABASE_URL)
SERVICE_KEY=$(read_env SUPABASE_SERVICE_ROLE_KEY)

if [ -z "$SUPABASE_URL" ] || [ -z "$SERVICE_KEY" ]; then
  log "ERROR: .env.local に NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY がありません"
  exit 1
fi

response=$(curl -s --max-time 20 \
  "$SUPABASE_URL/rest/v1/news_articles?select=id&note_publish_requested_at=not.is.null&note_draft_url=is.null&limit=1" \
  -H "apikey: $SERVICE_KEY" -H "Authorization: Bearer $SERVICE_KEY") || {
  log "WARN: Supabase への問い合わせに失敗（次回リトライ）"
  exit 0
}

if ! printf '%s' "$response" | grep -q '"id"'; then
  # 正常な空キュー。ログは1行だけ残す（後から「動いていた」と分かるように）。
  log "queue empty"
  exit 0
fi

stamp=$(date +%Y%m%d-%H%M%S)
log "queue not empty — running publish-queued.ts"
npx tsx scripts/publish-queued.ts 2>&1 | tee "logs/note-queue-${stamp}.log"
status=${PIPESTATUS[0]}
if [ "$status" -eq 0 ]; then
  log "publish-queued.ts 完了 (log: logs/note-queue-${stamp}.log)"
else
  log "ERROR: publish-queued.ts が exit $status で終了 (log: logs/note-queue-${stamp}.log)"
fi

# ログが無限に増えないように軽く掃除する。
tail -n 2000 "$HEARTBEAT" > "$HEARTBEAT.tmp" && mv "$HEARTBEAT.tmp" "$HEARTBEAT"
find logs -name 'note-queue-*.log' -mtime +30 -delete 2>/dev/null || true

exit "$status"
