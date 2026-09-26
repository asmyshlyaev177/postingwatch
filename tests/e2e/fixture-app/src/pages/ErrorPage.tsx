/**
 * Simulates a 500-error page.
 * Contains phrases from ERROR_TEXT_PHRASES so the scraper sets result.error.
 */
export function ErrorPage() {
  return (
    <div>
      <h1>500 Internal Server Error</h1>
      <p>Something went wrong on our end. Please try again later.</p>
    </div>
  );
}
