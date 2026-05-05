// ── Bot phrase detection ──────────────────────────────────────────────────────

export const BOT_PHRASES = [
  'checking your browser',
  'just a moment',
  'ddos protection',
  'verify you are human',
  "prove you're human",
  'are you a robot',
  'enable javascript and cookies',
  'too many requests',
  'security verification',
  'malicious bots',
  'ray id',
  'performance and security by cloudflare',
];

export function looksLikeBotPage(text: string): boolean {
  const lc = text.toLowerCase();
  return BOT_PHRASES.filter((p) => lc.includes(p)).length >= 1;
}
