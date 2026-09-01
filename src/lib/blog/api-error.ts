// AI APIの失敗理由を日本語で1行に要約する。
//
// 実際に起きた事故: Anthropic APIの利用上限（$10）に達してブログ生成が
// 3日間止まっていたが、ログを見るまで誰も気づけなかった。利用上限・課金系の
// エラーはその場でそれと分かる文言にしておく。
const LIMIT_PATTERNS = [
  /credit balance is too low/i,
  /insufficient[_ ]quota/i,
  /quota/i,
  /billing/i,
  /RESOURCE_EXHAUSTED/i,
  /rate[_ ]limit/i,
  /exceeded your current/i,
  /usage limit/i,
  /spend limit/i,
];

export function isApiLimitError(e: unknown): boolean {
  const status = (e as { status?: number } | null)?.status;
  const msg = e instanceof Error ? e.message : String(e);
  if (status === 429 || status === 402) return true;
  return LIMIT_PATTERNS.some((re) => re.test(msg));
}

export function describeApiError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (isApiLimitError(e)) {
    return `${msg}\n     ↳ AI APIの利用上限・残高・レート制限に達している可能性があります。コンソールで上限額と残高を確認してください。`;
  }
  return msg;
}
