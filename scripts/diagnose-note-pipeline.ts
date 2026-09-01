// note下書きパイプラインの健康診断。
//
//   npx tsx scripts/diagnose-note-pipeline.ts            # フル診断
//   npx tsx scripts/diagnose-note-pipeline.ts --no-session  # noteログイン確認を省略
//
// 「noteへの下書きが作成されない」ときに、どこで止まっているのかを1コマンドで
// 切り分けるためのスクリプト。チェック順は実際の処理の流れと同じ:
//   .env.local → launchd ジョブ → 実行ログ → noteセッション → Supabaseのキュー
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';
import type { Database } from '../src/lib/database.types';

const REPO_DIR = process.cwd();
const CHECK_SESSION = !process.argv.includes('--no-session');
const LABELS = ['com.kagoshima-circular-hub.blog', 'com.kagoshima-circular-hub.note-queue'];
const REQUIRED_ENV = ['NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'];
const OPTIONAL_ENV = ['ANTHROPIC_API_KEY', 'GEMINI_API_KEY'];

const problems: string[] = [];
const ok = (msg: string) => console.log(`  ✓ ${msg}`);
const warn = (msg: string) => console.log(`  ⚠ ${msg}`);
const bad = (msg: string, fix: string) => {
  console.log(`  ✗ ${msg}`);
  problems.push(`${msg}\n     → ${fix}`);
};

function loadDotenv(file = '.env.local') {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  }
}

function ago(d: Date): string {
  const h = (Date.now() - d.getTime()) / 3_600_000;
  if (h < 1) return `${Math.round(h * 60)}分前`;
  if (h < 48) return `${Math.round(h)}時間前`;
  return `${Math.round(h / 24)}日前`;
}

function section(title: string) {
  console.log(`\n${title}`);
}

function checkEnv() {
  section('1. .env.local');
  if (!fs.existsSync('.env.local')) {
    bad('.env.local がありません', 'リポジトリ直下に .env.local を用意してください');
    return;
  }
  loadDotenv();
  for (const key of REQUIRED_ENV) {
    if (process.env[key]) ok(`${key} あり`);
    else bad(`${key} がありません`, '.env.local に追加してください');
  }
  for (const key of OPTIONAL_ENV) {
    if (process.env[key]) ok(`${key} あり`);
    else warn(`${key} がありません（${key === 'GEMINI_API_KEY' ? 'カバー画像なしで下書きは作成されます' : 'ブログ本文の生成ができません'}）`);
  }
}

function checkLaunchd() {
  section('2. launchd ジョブ（Mac mini でのみ有効）');
  if (os.platform() !== 'darwin') {
    warn(`macOS ではないため確認をスキップしました（${os.platform()}）`);
    return;
  }
  const agentsDir = path.join(os.homedir(), 'Library', 'LaunchAgents');
  let listed = '';
  try {
    listed = execFileSync('launchctl', ['list'], { encoding: 'utf8' });
  } catch {
    warn('launchctl list を実行できませんでした');
  }

  for (const label of LABELS) {
    const plist = path.join(agentsDir, `${label}.plist`);
    if (!fs.existsSync(plist)) {
      bad(`${label} が未インストール`, './scripts/install-launchd.sh を実行してください');
      continue;
    }
    const body = fs.readFileSync(plist, 'utf8');
    // plist に書かれたリポジトリパスが、いま居るリポジトリと一致しているか。
    // ここがズレると launchd は毎回失敗するのに、症状は「何も起きない」だけ。
    if (!body.includes(REPO_DIR)) {
      const referenced = /<string>([^<]*\/scripts\/run-[^<]*)<\/string>/.exec(body)?.[1] ?? '(不明)';
      bad(
        `${label} が別のパスを参照しています: ${referenced}`,
        `このリポジトリ（${REPO_DIR}）で ./scripts/install-launchd.sh を実行して再インストールしてください`,
      );
    } else if (!listed.includes(label)) {
      bad(`${label} が launchctl に登録されていません`, './scripts/install-launchd.sh を実行してください');
    } else {
      const status = listed.split('\n').find((l) => l.includes(label))?.trim().split(/\s+/) ?? [];
      const lastExit = status[1];
      if (lastExit && lastExit !== '0' && lastExit !== '-') {
        bad(`${label} の前回終了コードが ${lastExit}`, 'logs/ の該当ログを確認してください');
      } else {
        ok(`${label} 登録済み（前回終了コード ${lastExit ?? '-'}）`);
      }
    }
  }

  // logs/ が無いと launchd はジョブの起動自体に失敗する（StandardOutPath の親が必要）。
  if (!fs.existsSync(path.join(REPO_DIR, 'logs'))) {
    bad('logs/ ディレクトリがありません', 'mkdir -p logs（./scripts/install-launchd.sh でも作成されます）');
  } else {
    ok('logs/ ディレクトリあり');
  }
}

function checkHeartbeats() {
  section('3. 実行ログ（ジョブが動いた形跡）');
  const files: [string, string, number][] = [
    ['logs/daily-blog.log', '毎朝のブログ生成ジョブ', 36],
    ['logs/note-queue.log', 'note下書きキュー監視ジョブ', 1],
  ];
  for (const [file, label, staleHours] of files) {
    if (!fs.existsSync(file)) {
      warn(`${label}: ${file} がありません（まだ一度も動いていない可能性）`);
      continue;
    }
    const mtime = fs.statSync(file).mtime;
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    const last = lines[lines.length - 1] ?? '';
    const stale = Date.now() - mtime.getTime() > staleHours * 3_600_000;
    if (stale) {
      bad(
        `${label}: 最終実行が ${ago(mtime)}（想定より古い）`,
        'launchd ジョブが停止しています。./scripts/install-launchd.sh を実行してください',
      );
    } else {
      ok(`${label}: 最終実行 ${ago(mtime)}`);
    }
    console.log(`     最終行: ${last.slice(0, 120)}`);
    const errors = lines.filter((l) => l.includes('ERROR')).slice(-3);
    for (const e of errors) console.log(`     ERROR: ${e.slice(0, 160)}`);
  }
}

async function checkNoteSession() {
  section('4. note.com のログインセッション');
  const statePath = 'auth/note-state.json';
  if (!fs.existsSync(statePath)) {
    bad(`${statePath} がありません`, 'npx tsx scripts/note-login.ts を実行してログインし直してください');
    return;
  }
  ok(`${statePath} あり（更新 ${ago(fs.statSync(statePath).mtime)}）`);

  if (!CHECK_SESSION) {
    warn('--no-session が指定されたため、セッションの有効性は未確認です');
    return;
  }

  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ storageState: statePath, locale: 'ja-JP' });
    const page = await context.newPage();
    await page.goto('https://editor.note.com/new', { waitUntil: 'domcontentloaded', timeout: 30_000 });
    if (page.url().includes('/login')) {
      bad(
        'noteのセッションが切れています（エディタを開くとログイン画面に飛ばされます）',
        'npx tsx scripts/note-login.ts を実行してログインし直してください',
      );
    } else {
      ok('noteのセッションは有効です（エディタを開けました）');
    }
  } catch (e) {
    bad(`noteエディタを開けませんでした: ${(e as Error).message}`, 'ネットワークと npx tsx scripts/note-login.ts を確認してください');
  } finally {
    await browser.close();
  }
}

async function checkQueue() {
  section('5. Supabase のキュー状況');
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    warn('Supabase の環境変数がないため確認をスキップしました');
    return;
  }
  const supabase = createClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
  );

  const base = () => supabase.from('news_articles').select('id', { count: 'exact' });

  const count = async (
    build: (q: ReturnType<typeof base>) => ReturnType<typeof base>,
  ): Promise<number> => {
    const { count: n, error } = await build(base()).limit(1);
    if (error) throw new Error(error.message || JSON.stringify(error));
    return n ?? 0;
  };

  const requested = await count((q) =>
    q.not('note_publish_requested_at', 'is', null).is('note_draft_url', null),
  );
  const generatedNoDraft = await count((q) => q.not('blog_body', 'is', null).is('note_draft_url', null));
  const blogCandidates = await count((q) =>
    q.is('note_draft_url', null).is('blog_body', null).not('ai_summary', 'is', null).not('raw_excerpt', 'is', null),
  );

  console.log(`  ・下書き作成待ち（ダッシュボードで依頼済み）: ${requested} 件`);
  console.log(`  ・本文生成済みだが下書き未作成: ${generatedNoDraft} 件`);
  console.log(`  ・毎朝のブログ生成の対象になりうる記事: ${blogCandidates} 件`);

  const { data: latest } = await supabase
    .from('news_articles')
    .select('blog_title, title, note_draft_url, created_at')
    .not('note_draft_url', 'is', null)
    .order('created_at', { ascending: false })
    .limit(1);
  const row = latest?.[0] as { blog_title: string | null; title: string; note_draft_url: string | null; created_at: string } | undefined;
  if (row) {
    console.log(`  ・直近の下書き: ${(row.blog_title ?? row.title).slice(0, 50)}`);
    console.log(`      ${row.note_draft_url}`);
  } else {
    warn('note下書きがまだ1件もありません');
  }

  if (requested > 0) {
    warn(`${requested} 件が依頼済みのまま残っています（監視ジョブが処理できていません）`);
  }
}

async function main() {
  console.log('note下書きパイプライン 健康診断');
  console.log(`リポジトリ: ${REPO_DIR}`);

  checkEnv();
  checkLaunchd();
  checkHeartbeats();
  await checkNoteSession();
  try {
    await checkQueue();
  } catch (e) {
    bad(`Supabase への問い合わせに失敗: ${(e as Error).message}`, 'NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY とネットワークを確認してください');
  }

  section('診断結果');
  if (problems.length === 0) {
    console.log('  ✅ 問題は見つかりませんでした。');
    console.log('  すぐに下書きを作りたい場合: npx tsx scripts/publish-queued.ts');
    return;
  }
  console.log(`  ❌ ${problems.length} 件の問題が見つかりました:\n`);
  problems.forEach((p, i) => console.log(`  ${i + 1}. ${p}\n`));
  process.exitCode = 1;
}

main().catch((e) => {
  console.error('[diagnose-note-pipeline] FATAL:', e);
  process.exit(1);
});
