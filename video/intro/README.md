# Kagoshima Circular Hub 紹介動画（HyperFrames）

[HyperFrames](https://hyperframes.heygen.com) で作った 31 秒・1920×1080 の紹介動画のソースです。
HTML + CSS + GSAP で構成されており、`index.html` を編集すれば内容を変更できます。

## 構成

| 秒 | シーン | 内容 |
|----|--------|------|
| 0–5 | オープニング | タイトルと「点」が「円」につながるモチーフ |
| 5–12 | 課題 | 県内43市町村の補助金・法規制情報がバラバラ |
| 12–22 | 解決 | 毎朝6:40自動更新 / AI要約 / 支援施策カレンダー |
| 22–27 | 対象 | 産廃処理業者 / 中小製造業 / 自治体担当者 |
| 27–31 | クロージング | ロゴと「2026年度の法規制対応は、ここから。」 |

## 必要なもの

- Node.js 22 以上
- FFmpeg
- 日本語フォント（Google Fonts の Noto Sans JP を読み込む。オフライン時は Noto Sans CJK JP にフォールバック）

## コマンド

```bash
cd video/intro
npm run check    # lint・レイアウト・コントラストの検査
npm run dev      # ブラウザでプレビュー
npm run render   # renders/ に MP4 を出力
```

特定のファイル名で出力する場合:

```bash
npx --yes hyperframes@0.10.72 render -o renders/kagoshima-circular-hub-intro.mp4
```

## 備考

- 現状は無音です。BGM を付ける場合は `<audio>` 要素を追加してください。
- `renders/` と `.hyperframes/` は Git 管理外です。
