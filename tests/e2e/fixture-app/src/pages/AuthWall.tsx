/**
 * Simulates a login-wall page.
 * Contains 2+ phrases from AUTH_TEXT_PHRASES so the scraper detects authRequired.
 */
export function AuthWall() {
  return (
    <div>
      <h1>Sign in to continue</h1>
      <p>Please sign in to access job listings.</p>
      <form>
        <label>
          Enter your email address
          <input type="email" name="email" />
        </label>
        <label>
          Password
          <input type="password" name="password" />
        </label>
        <button type="submit">Log in to your account</button>
      </form>
    </div>
  );
}
