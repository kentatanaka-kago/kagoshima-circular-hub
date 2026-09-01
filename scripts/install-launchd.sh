#!/bin/bash
# Installs (or reinstalls) the two launchd jobs that create note.com drafts,
# with paths derived from THIS checkout — so the jobs can never drift away
# from where the repository actually lives.
#
#   ./scripts/install-launchd.sh              # install / reinstall both jobs
#   ./scripts/install-launchd.sh --uninstall  # remove both jobs
#
# Jobs:
#   com.kagoshima-circular-hub.blog        毎朝06:00 JST  scripts/run-daily-blog.sh
#   com.kagoshima-circular-hub.note-queue  5分ごと        scripts/run-note-queue.sh
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
AGENTS_DIR="$HOME/Library/LaunchAgents"
LABELS=(com.kagoshima-circular-hub.blog com.kagoshima-circular-hub.note-queue)

if [ "$(uname)" != "Darwin" ]; then
  echo "✗ launchd は macOS 専用です（このマシンは $(uname)）。" >&2
  exit 1
fi

uninstall() {
  for label in "${LABELS[@]}"; do
    launchctl bootout "gui/$UID/$label" 2>/dev/null || true
    rm -f "$AGENTS_DIR/$label.plist"
    echo "✓ removed $label"
  done
}

if [ "${1:-}" = "--uninstall" ]; then
  uninstall
  exit 0
fi

# launchd fails to spawn a job when the parent directory of StandardOutPath
# does not exist. logs/ is gitignored, so a fresh clone has none — this is a
# classic "ジョブが黙って動かない" cause.
mkdir -p "$REPO_DIR/logs" "$AGENTS_DIR"

for label in "${LABELS[@]}"; do
  template="$REPO_DIR/scripts/launchd/$label.plist.template"
  target="$AGENTS_DIR/$label.plist"
  if [ ! -f "$template" ]; then
    echo "✗ template not found: $template" >&2
    exit 1
  fi
  sed "s|__REPO_DIR__|$REPO_DIR|g" "$template" > "$target"
  launchctl bootout "gui/$UID/$label" 2>/dev/null || true
  launchctl bootstrap "gui/$UID" "$target"
  echo "✓ installed $label → $target"
done

chmod +x "$REPO_DIR/scripts/run-daily-blog.sh" "$REPO_DIR/scripts/run-note-queue.sh"

echo ""
echo "リポジトリ: $REPO_DIR"
echo "現在の登録状況:"
for label in "${LABELS[@]}"; do
  if launchctl list | grep -q "$label"; then
    launchctl list | grep "$label" | sed 's/^/  /'
  else
    echo "  ✗ $label が launchctl list に見つかりません"
  fi
done
echo ""
echo "動作確認:  npx tsx scripts/diagnose-note-pipeline.ts"
