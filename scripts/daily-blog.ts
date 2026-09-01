// Daily blog pipeline: pick the freshest high-relevance article, generate
// a Claude-written explainer + a Nano-Banana cover, save a local Markdown
// draft, push a DRAFT to note.com, record the URL back to Supabase.
//
// Run manually:      npx tsx scripts/daily-blog.ts
// Run with launchd:  see Library/LaunchAgents/com.kagoshima-circular-hub.blog.plist
import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { generateBlogPost } from '../src/lib/blog/generate';
import { generateCoverImage } from '../src/lib/blog/cover-image';
import { publishToNoteDraft } from '../src/lib/blog/note-publisher';
import { describeApiError } from '../src/lib/blog/api-error';
import type { Database, NewsArticle } from '../src/lib/database.types';

function loadDotenv(file = '.env.local') {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}

loadDotenv();

const DRY_RUN = process.argv.includes('--dry-run') || process.env.BLOG_DRY_RUN === '1';
// Cover image generation (Gemini 2.5 Flash Image / Nano Banana) is metered,
// so it's opt-in. Pass --cover or BLOG_COVER=1 to generate one.
const COVER = process.argv.includes('--cover') || process.env.BLOG_COVER === '1';
const HUB_BASE = 'https://kagoshima-circular-hub.vercel.app';

async function main() {
  const supabase = createClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
  );

  const { data, error } = await supabase
    .from('news_articles')
    .select('*')
    .is('note_draft_url', null)
    .is('blog_body', null)
    .not('ai_summary', 'is', null)
    .not('raw_excerpt', 'is', null)
    .order('published_at', { ascending: false, nullsFirst: false })
    .limit(20);
  if (error) throw error;
  if (!data || data.length === 0) {
    console.log('No unblogged articles found. Nothing to do.');
    return;
  }

  const article = pickBest(data as NewsArticle[]);
  console.log(`Selected article: ${article.title.slice(0, 80)}`);
  console.log(`Source: ${article.source_name} | ${article.source_url}`);

  console.log('\n1/3 Generating blog post (Claude Sonnet 4.5)…');
  let post: Awaited<ReturnType<typeof generateBlogPost>>;
  try {
    post = await generateBlogPost(article);
  } catch (e) {
    throw new Error(`ブログ本文の生成に失敗: ${describeApiError(e)}`);
  }
  console.log(`  ✓ title: ${post.title.slice(0, 80)}`);
  console.log(`  ✓ body: ${post.body.length} chars`);
  console.log(`  ✓ hashtags: ${post.hashtags.join(' ')}`);

  const hubUrl = `${HUB_BASE}/news/${article.id}`;
  const bodyWithHub = `${post.body}\n\n---\n\n📎 鹿児島サーキュラーハブで詳細を見る:\n${hubUrl}\n`;

  let pngBuffer: Buffer | undefined;
  if (COVER) {
    console.log('\n2/3 Generating cover image (Nano Banana)…');
    // カバー画像は必須ではない。ここで失敗しても下書き作成は続ける。
    try {
      const cover = await generateCoverImage({
        title: post.title,
        tags: article.tags,
        summary: article.ai_summary,
      });
      pngBuffer = cover.pngBuffer;
      console.log(`  ✓ ${pngBuffer.length.toLocaleString()} bytes, model ${cover.model}`);
    } catch (e) {
      console.warn(`  ⚠ カバー画像の生成に失敗（本文のみで続行）: ${describeApiError(e)}`);
    }
  } else {
    console.log('\n2/3 Cover image skipped (default; pass --cover or BLOG_COVER=1 to enable)');
  }

  // Save locally
  const stamp = new Date().toISOString().slice(0, 10);
  const dir = path.join('drafts', `${stamp}_${article.id.slice(0, 8)}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'post.md'),
    `# ${post.title}\n\n${bodyWithHub}\n${post.hashtags.join(' ')}\n`,
  );
  if (pngBuffer) fs.writeFileSync(path.join(dir, 'cover.png'), pngBuffer);
  fs.writeFileSync(
    path.join(dir, 'meta.json'),
    JSON.stringify({ article_id: article.id, source_url: article.source_url, hub_url: hubUrl, post }, null, 2),
  );
  console.log(`  ✓ local drafts → ${dir}`);

  if (DRY_RUN) {
    console.log('\n[dry-run] Skipping note.com upload.');
    return;
  }

  console.log('\n3/3 Uploading draft to note.com (Playwright)…');
  let draftUrl = '';
  try {
    const result = await publishToNoteDraft({
      title: post.title,
      body: bodyWithHub,
      hashtags: post.hashtags,
      ...(pngBuffer ? { coverPng: pngBuffer } : {}),
    });
    draftUrl = result.draftUrl;
    console.log(`  ✓ draft URL: ${draftUrl}`);
    if (result.screenshotPath) console.log(`  ✓ screenshot: ${result.screenshotPath}`);
  } catch (e) {
    console.error(`  ✗ note upload failed: ${(e as Error).message}`);
    await supabase
      .from('news_articles')
      .update({ blog_title: post.title, blog_body: bodyWithHub } as never)
      .eq('id', article.id);
    throw e;
  }

  console.log('\nPersisting state to Supabase…');
  await supabase
    .from('news_articles')
    .update({
      blog_title: post.title,
      blog_body: bodyWithHub,
      note_draft_url: draftUrl,
    } as never)
    .eq('id', article.id);
  console.log('  ✓ note_draft_url written');

  console.log('\n✅ Done. Review the draft on note.com → 手動で公開ボタンを押してください。');
  console.log(`   ${draftUrl}`);
}

function pickBest(articles: NewsArticle[]): NewsArticle {
  const priorityTags = new Set(['補助金', 'サーキュラー', '脱炭素']);
  return [...articles].sort((a, b) => {
    const pa = a.tags.filter((t) => priorityTags.has(t)).length;
    const pb = b.tags.filter((t) => priorityTags.has(t)).length;
    if (pb !== pa) return pb - pa;
    const da = a.published_at ? new Date(a.published_at).getTime() : 0;
    const db = b.published_at ? new Date(b.published_at).getTime() : 0;
    return db - da;
  })[0];
}

main().catch((e) => {
  console.error('[daily-blog] FATAL:', e);
  process.exit(1);
});
