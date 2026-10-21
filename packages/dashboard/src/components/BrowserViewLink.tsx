import { BROWSER_VIEW_URL } from '@postingwatch/core/browser-view';
import type { BrowserContainerStatus } from '../api';
import { useBrowserContainer } from '../hooks/useBrowserContainer';
import { useSettings } from '../hooks/useSettings';
import { Button } from './ui/button';

const OFF_REASON =
  'The browsers run on this desktop. Choose a container in Settings, Main, Browser to see them here.';
const BUILDING_REASON = 'The browser image is being built. See Settings, Main, Browser.';

/** Why the link is off for each state short of ready; off itself is the saved mode's call. */
const STATE_REASONS: Record<Exclude<BrowserContainerStatus['state'], 'ready'>, string> = {
  off: OFF_REASON,
  checking: BUILDING_REASON,
  building: BUILDING_REASON,
  missing: 'This machine is missing what the container needs. See Settings, Main, Browser.',
  failed: 'The browser image failed to build. See Settings, Main, Browser.',
};

function OpenLink() {
  return (
    <Button size="sm" variant="ghost" className="text-muted-foreground" asChild>
      <a
        href={BROWSER_VIEW_URL}
        target="_blank"
        rel="noopener noreferrer"
        title="The container's browsers, in a new tab"
      >
        Browser
      </a>
    </Button>
  );
}

function DisabledButton({ reason }: { reason: string | undefined }) {
  // The title sits on the wrapper: a disabled button takes no pointer events, so its own never shows.
  return (
    <span title={reason} className="inline-flex">
      <Button
        size="sm"
        variant="ghost"
        disabled
        aria-description={reason}
        className="text-muted-foreground"
      >
        Browser
      </Button>
    </span>
  );
}

/** The container's browsers in a new tab, where a captcha is solved, once their image is built. */
export function BrowserViewLink() {
  const mode = useSettings().data?.browserContainer;
  const state = useBrowserContainer().data?.state;
  // Off needs no status: the saved mode alone says the browsers are on this desktop.
  if (mode === 'off') return <DisabledButton reason={OFF_REASON} />;
  if (!mode || !state) return <DisabledButton reason={undefined} />;
  if (state === 'ready') return <OpenLink />;
  return <DisabledButton reason={STATE_REASONS[state]} />;
}
