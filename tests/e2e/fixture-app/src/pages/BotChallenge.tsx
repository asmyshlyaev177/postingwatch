/**
 * Simulates a Cloudflare-style bot challenge page.
 * Contains phrases from BOT_PHRASES ("checking your browser" + "just a moment")
 * so isBotPage() returns true and the scraper sets botBlocked.
 */
export function BotChallenge() {
  return (
    <div>
      <h1>Checking your browser before accessing the site.</h1>
      <p>Just a moment while we verify your request is not automated.</p>
      <div className="cf-browser-verification" />
    </div>
  );
}
