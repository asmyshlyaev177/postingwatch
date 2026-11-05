import type { BrowserContainerStatus } from '../api';
import { useBrowserContainer } from '../hooks/useBrowserContainer';
import { useSettings } from '../hooks/useSettings';
import { BROWSER_START_PATH } from '../routes';
import { Button } from './ui/button';
import { DisabledButton } from './DisabledButton';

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
      {/* The start page, not the view: the container runs only once a fetch or login browser starts it. */}
      <a
        href={BROWSER_START_PATH}
        target="_blank"
        rel="noopener noreferrer"
        title="The container's browsers, in a new tab"
      >
        Browser
      </a>
    </Button>
  );
}

/** The container's browsers in a new tab, where a captcha is solved, once their image is built. */
export function BrowserViewLink() {
  const mode = useSettings().data?.browserContainer;
  const state = useBrowserContainer().data?.state;
  // Off needs no status: the saved mode alone says the browsers are on this desktop.
  if (mode === 'off') return <DisabledButton reason={OFF_REASON}>Browser</DisabledButton>;
  if (!mode || !state) return <DisabledButton reason={undefined}>Browser</DisabledButton>;
  if (state === 'ready') return <OpenLink />;
  return <DisabledButton reason={STATE_REASONS[state]}>Browser</DisabledButton>;
}
