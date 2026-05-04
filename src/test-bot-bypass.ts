import { extractPageContent } from './browser.js';

const url =
  'https://jobicy.com/jobs/142967-python-react-engineer-with-ai-remote-latam?ref=https://remotefrontendjobs.com';

console.log(`[test] Fetching: ${url}`);
const content = await extractPageContent(url, 'body', 1500);

console.log(`\n[test] Landed URL: ${content.currentUrl}`);
console.log(`[test] Text length: ${content.text.length} chars`);
console.log(`[test] Links found: ${content.links.length}`);
console.log(`\n[test] First 500 chars of text:\n${content.text.slice(0, 500)}`);
