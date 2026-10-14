import { useId, useState } from 'react';
import { Link, useMatch } from 'react-router';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import { AlertCircle } from 'lucide-react';
import type { ModelOutage } from '../api';
import { useHealth } from '../hooks/useJobs';
import { SETTINGS_PATH, settingsPath } from '../routes';
import { Button } from './ui/button';
import { Modal } from './ui/modal';

dayjs.extend(relativeTime);

/** When the outage this browser last closed began: a later one opens the dialog again. */
const CLOSED_KEY = 'postingwatch:model-down-closed';

/**
 * The model left jobs in a row unanswered, so the API stopped the fetch run and holds
 * the queue until the next one. The way on is another model saved in Settings, then Run.
 */
export function ModelDownDialog() {
  const outage = useHealth()?.modelOutage ?? null;
  const isOnSettings = useMatch(SETTINGS_PATH) !== null;
  const [closedSince, setClosedSince] = useState(() => localStorage.getItem(CLOSED_KEY) ?? '');
  if (!outage || isOnSettings || String(outage.since) === closedSince) return null;

  // Remembered, so coming back from Settings finds the list rather than the dialog.
  const close = () => {
    localStorage.setItem(CLOSED_KEY, String(outage.since));
    setClosedSince(String(outage.since));
  };
  return <OutageDialog outage={outage} onClose={close} />;
}

function OutageDialog({ outage, onClose }: { outage: ModelOutage; onClose: () => void }) {
  const titleId = useId();
  return (
    <Modal aria-labelledby={titleId} onClose={onClose} className="w-[min(30rem,92vw)]">
      <div className="space-y-3 p-5 text-sm">
        <h2 id={titleId} className="flex items-center gap-2 font-semibold text-destructive">
          <AlertCircle className="h-4 w-4 shrink-0" />
          The AI model is not answering
        </h2>
        <p>
          The model gave no answer for the last {outage.jobs === 1 ? 'job' : `${outage.jobs} jobs`},{' '}
          {dayjs(outage.since).fromNow()}. Queued jobs wait for the next fetch run, and a run
          started here has been stopped.
        </p>
        {outage.lastError && (
          <p className="break-words font-mono text-xs text-muted-foreground">{outage.lastError}</p>
        )}
        {/* The classifier reads the saved model; a test in Settings saves nothing. */}
        <p>Pick another model in Settings, test it and save it, then press Run.</p>
        <div className="flex justify-end gap-2 pt-1">
          <Button size="sm" variant="ghost" onClick={onClose}>
            Close
          </Button>
          <Button size="sm" asChild>
            <Link to={settingsPath('ai')} onClick={onClose}>
              Open settings
            </Link>
          </Button>
        </div>
      </div>
    </Modal>
  );
}
