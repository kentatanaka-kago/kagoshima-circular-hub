# note下書きパイプライン 運用メモ

「noteに下書きが作られない」ときの調べ方と直し方。

## 全体の流れ

```
GitHub Actions (1日4回)  →  /api/cron/aggregate  →  Supabase に記事が溜まる
        ↓
Mac mini の launchd
  ├ com.kagoshima-circular-hub.blog        毎朝06:00 JST
  │    scripts/daily-blog.ts
  │    記事を1本選ぶ → Claudeで本文生成 → note下書き作成 → note_draft_url を保存
  │
  └ com.kagoshima-circular-hub.note-queue  5分ごと
       /admin の「note下書き」ボタンで依頼された記事を処理
       scripts/publish-queued.ts → note下書き作成 → note_draft_url を保存
```

**下書き作成は Mac mini の上でしか動かない。** note.com のログインCookie
（`auth/note-state.json`）と Playwright が必要なため、Vercel や GitHub Actions
では実行できない。Mac mini がスリープ・電源断・ジョブ未登録なら何も起きない。

## まず1コマンド

```bash
cd <リポジトリ>
npx tsx scripts/diagnose-note-pipeline.ts
```

`.env.local` / launchd登録 / 実行ログ / noteセッション / キュー状況を順に確認し、
問題と対処法を出力する。

## よくある原因

| 症状 | 原因 | 対処 |
|------|------|------|
| 何日も下書きが増えない | AI APIの利用上限（残高・spend limit）に到達 | コンソールで上限額を引き上げる。ログに「利用上限…の可能性」と出る |
| 依頼したのに作られない | launchd ジョブ未登録／リポジトリを移動してパスがズレた | `./scripts/install-launchd.sh` |
| ログイン画面に飛ばされる | noteのセッション切れ | `npx tsx scripts/note-login.ts` |
| ジョブが起動すらしない | `logs/` が無い（launchd は出力先の親ディレクトリが必要） | `mkdir -p logs`（install-launchd.sh でも作成） |
| 本文が空の下書きになる | note エディタの貼り付け失敗 | `drafts/verify-fail.png` を確認 |

## launchd ジョブの登録

```bash
./scripts/install-launchd.sh              # 登録・再登録（パスは今のリポジトリから自動生成）
./scripts/install-launchd.sh --uninstall  # 解除
launchctl list | grep kagoshima-circular-hub
```

plist をリポジトリに直接置かず `scripts/launchd/*.plist.template` から生成するのは、
リポジトリを移動したときにパスがズレて「黙って動かない」状態になるのを防ぐため。

## 手動で動かす

```bash
npx tsx scripts/daily-blog.ts --dry-run   # 生成だけ試す（noteには投稿しない）
npx tsx scripts/daily-blog.ts             # 毎朝のジョブと同じ処理
npx tsx scripts/publish-queued.ts         # /admin で依頼済みの記事を処理
npx tsx scripts/publish-queued.ts --no-cover  # カバー画像なしで処理
```

## ログ

| ファイル | 中身 |
|----------|------|
| `logs/daily-blog.log` | 毎朝のジョブの実行記録（1行/回） |
| `logs/note-queue.log` | 5分ごとの監視ジョブの実行記録（1行/回） |
| `logs/daily-blog-<日時>.log` | その回の詳細出力 |
| `logs/note-queue-<日時>.log` | その回の詳細出力 |
| `logs/launchd.err.log` | launchd 自体のエラー |

ハートビート行が途切れていれば「ジョブが動いていない」、`ERROR` 行があれば
「動いたが失敗した」と切り分けられる。
