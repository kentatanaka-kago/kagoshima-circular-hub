// Picks up articles queued from the admin dashboard's「note下書き」button
// (note_publish_requested_at IS NOT NULL AND note_draft_url IS NULL) and
// pushes each one to note.com as a draft via Playwright. Runs locally on
// the Mac that has auth/note-state.json — either manually or via launchd
// (scripts/launchd/com.kagoshima-circular-hub.note-queue.plist.template,
// installed by scripts/install-launchd.sh, every 5 min).
//
// Usage: npx tsx scripts/publish-queued.ts [--limit 1] [--dry-run] [--all] [--no-cover]
//   --all:      legacy behavior — process every generated-but-unpublished
//               article even without an explicit dashboard request.
//   --no-cover: skip cover image generation entirely (no Gemini call).
import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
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
const ALL = process.argv.includes('--all');
const NO_COVER = process.argv.includes('--no-cover') || process.env.BLOG_COVER === '0';
const limitArg = process.argv.indexOf('--limit');
const LIMIT = limitArg >= 0 ? Number(process.argv[limitArg + 1]) : 5;

// Cover image generation is a nice-to-have. A Gemini outage, a missing
// GEMINI_API_KEY or a quota error must never block the draft itself —
// otherwise a queued article silently retries forever and the user just
// sees "note下書きが作成されない".
async function tryGenerateCover(article: NewsArticle, title: string): Promise<Buffer | undefined> {
  if (NO_COVER) {
    console.log('  Cover image skipped (--no-cover)');
    return undefined;
  }
  try {
    console.log('  Generating cover image (Nano Banana)…');
    const { pngBuffer, model } = await generateCoverImage({
      title,
      tags: article.tags,
      summary: article.ai_summary,
    });
    console.log(`  ✓ ${pngBuffer.length.toLocaleString()} bytes, model ${model}`);
    return pngBuffer;
  } catch (e) {
    console.warn(`  ⚠ カバー画像の生成に失敗しました（本文のみで下書きを作成します）: ${describeApiError(e)}`);
    return undefined;
  }
}

async function main() {
  const missing = ['NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'].filter((k) => !process.env[k]);
  if (missing.length) {
    throw new Error(`.env.local に ${missing.join(', ')} がありません`);
  }

  const supabase = createClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
  );

  let query = supabase
    .from('news_articles')
    .select('*')
    .is('note_draft_url', null)
    .not('blog_body', 'is', null);
  if (ALL) {
    query = query.order('published_at', { ascending: false, nullsFirst: false });
  } else {
    // Dashboard-requested queue, oldest request first.
    query = query
      .not('note_publish_requested_at', 'is', null)
      .order('note_publish_requested_at', { ascending: true });
  }
  const { data, error } = await query.limit(LIMIT);
  if (error) throw error;
  if (!data || data.length === 0) {
    console.log(ALL
      ? 'No queued articles (blog_body generated but not published). Nothing to do.'
      : 'No requested articles (note_publish_requested_at not set). Nothing to do.');
    return;
  }

  console.log(`Found ${data.length} queued article(s).`);

  const failures: { title: string; reason: string }[] = [];

  for (const article of data as NewsArticle[]) {
    console.log(`\n— ${article.title.slice(0, 80)}`);
    console.log(`  Source: ${article.source_name} | ${article.source_url}`);

    const title = article.blog_title ?? article.title;
    const body = article.blog_body!;

    // One bad article must not abort the rest of the queue.
    try {
      const pngBuffer = await tryGenerateCover(article, title);

      const stamp = new Date().toISOString().slice(0, 10);
      const dir = path.join('drafts', `${stamp}_${article.id.slice(0, 8)}`);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'post.md'), `# ${title}\n\n${body}\n`);
      if (pngBuffer) fs.writeFileSync(path.join(dir, 'cover.png'), pngBuffer);

      if (DRY_RUN) {
        console.log(`  [dry-run] Skipping note.com upload. Local draft → ${dir}`);
        continue;
      }

      // blog_body already contains hashtags appended by the admin generate API.
      const result = await publishToNoteDraft({
        title,
        body,
        hashtags: [],
        ...(pngBuffer ? { coverPng: pngBuffer } : {}),
      });
      console.log(`  ✓ draft URL: ${result.draftUrl}`);

      const { error: updErr } = await supabase
        .from('news_articles')
        .update({ note_draft_url: result.draftUrl } as never)
        .eq('id', article.id);
      if (updErr) throw new Error(`note_draft_url の保存に失敗: ${updErr.message}`);
      console.log('  ✓ note_draft_url written');
    } catch (e) {
      const reason = (e as Error).message;
      console.error(`  ✗ 下書き作成に失敗: ${reason}`);
      failures.push({ title: title.slice(0, 60), reason });
    }
  }

  if (failures.length) {
    console.error(`\n❌ ${failures.length} 件失敗（依頼はキューに残るので次回再試行されます）:`);
    for (const f of failures) console.error(`   - ${f.title}: ${f.reason}`);
    process.exitCode = 1;
    return;
  }

  console.log('\n✅ Done.');
}

main().catch((e) => {
  console.error('[publish-queued] FATAL:', e);
  process.exit(1);
});
