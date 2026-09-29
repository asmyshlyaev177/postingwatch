/**
 * Simulates a Cloudflare-style bot challenge page. Two challenge phrases
 * ("checking your browser" + "just a moment"), so the bot verdict reads it as a
 * challenge and the scraper reports the site bot-blocked.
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
