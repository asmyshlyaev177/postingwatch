/**
 * Debug classifyJobEligibility for a single URL.
 *
 *   tsx scripts/debug-eligibility.ts <url>
 *
 * Fetches the page text via the same browser/handler pipeline used in
 * production, then runs the eligibility classifier and prints the full
 * prompt, the input it sent, and the raw model output.
 *
 * Requires a running Chrome with CDP and Ollama up (same as `npm start`).
 */

import { extractPageContent } from '@jobbot/fetcher/browser';
import { getHandler } from '@jobbot/fetcher/handlers/index';
import { linkedinSearchHandler } from '@jobbot/fetcher/handlers/linkedin';
import { classifyJobEligibility } from '@jobbot/core/ollama';
import { config } from '@jobbot/core/config';

async function main() {
  const url = process.argv[2] ?? 'https://www.linkedin.com/jobs/view/4415180671/';
  console.log(`URL: ${url}`);

  // For LinkedIn /jobs/view/ detail URLs the registry returns the generic
  // handler (linkedinSearchHandler matches only list pages). Force the
  // LinkedIn handler — sans interactiveExtract, which is list-page only —
  // so the LinkedIn-specific networkIdleTimeoutMs override applies.
  const baseHandler = url.includes('linkedin.com/jobs/view')
    ? { ...linkedinSearchHandler, interactiveExtract: undefined }
    : getHandler(url);
  const { text } = await extractPageContent(url, 'body', 3000, baseHandler);

  console.log(`\npageText length: ${text.length} chars (will truncate to ${config.ollama.maxPageChars})`);
  console.log('\n=== PROMPT (system) ===\n' + config.eligibilityPrompt);
  console.log('\n=== USER CONTENT (truncated) ===\n' + `URL: ${url}\n\n${text.slice(0, config.ollama.maxPageChars)}`);

  const result = await classifyJobEligibility(url, text);
  console.log('\n=== RESULT ===');
  console.log(JSON.stringify(result, null, 2));
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error('Fatal:', err);
    process.exit(1);
  },
);
