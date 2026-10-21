import { useEffect, useId, useRef, useState } from 'react';
import type { BrowserContainerMode } from '@postingwatch/core/browser-container-modes';
import type { BrowserContainerStatus as Status, ContainerCheck } from '../api';
import { useBrowserContainer, useRebuildBrowserContainer } from '../hooks/useBrowserContainer';
import { useSettings } from '../hooks/useSettings';
import { elapsedOf } from '../lib/dates';
import { Button } from './ui/button';

/** Enough of the build's tail to see where it is, short enough to sit in the form. */
const LOG_LINES = 12;
const COPIED_MS = 2000;
const MONO_BOX =
  'whitespace-pre-wrap break-all rounded-md border border-border bg-muted/40 px-2 py-1.5 font-mono text-[11px] leading-snug';

type ViewProps = { status: Status };

function Muted({ children }: { children: React.ReactNode }) {
  return <p className="text-[11px] leading-snug text-muted-foreground">{children}</p>;
}

function CheckItem({ check, withFix }: { check: ContainerCheck; withFix: boolean }) {
  return (
    <li className="space-y-1">
      <p className="text-xs font-medium text-foreground">{check.title}</p>
      {check.detail && (
        <p className="break-all font-mono text-[11px] text-muted-foreground">{check.detail}</p>
      )}
      {withFix && check.fix && <pre className={MONO_BOX}>{check.fix}</pre>}
    </li>
  );
}

function CheckList({ checks, withFix = true }: { checks: ContainerCheck[]; withFix?: boolean }) {
  if (checks.length === 0) return null;
  return (
    <ul className="space-y-3">
      {checks.map((check) => (
        <CheckItem key={check.id} check={check} withFix={withFix} />
      ))}
    </ul>
  );
}

/** Keeps the newest line in view as polls bring more; not focusable, so tabbing passes over it. */
function LogTail({ log }: { log: string[] }) {
  const box = useRef<HTMLPreElement>(null);
  const tail = log.slice(-LOG_LINES);
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [log]);
  if (tail.length === 0) return null;
  return (
    <pre ref={box} className={`${MONO_BOX} max-h-48 overflow-y-auto`}>
      {tail.map((line, i) => (
        <div key={i}>{line}</div>
      ))}
    </pre>
  );
}

function RebuildButton({ label }: { label: string }) {
  const rebuild = useRebuildBrowserContainer();
  return (
    <div className="flex items-center gap-3">
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={rebuild.isPending}
        onClick={() => rebuild.mutate()}
      >
        {label}
      </Button>
      {rebuild.error && (
        <span className="text-[11px] text-destructive">{rebuild.error.message}</span>
      )}
    </div>
  );
}

type CopyState = 'idle' | 'copied' | 'failed';

function CopyButton({ text }: { text: string }) {
  const [state, setState] = useState<CopyState>('idle');
  useEffect(() => {
    if (state !== 'copied') return;
    const timer = setTimeout(() => setState('idle'), COPIED_MS);
    return () => clearTimeout(timer);
  }, [state]);
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => setState('copied'),
      () => setState('failed'),
    );
  return (
    <div className="flex items-center gap-3">
      <Button type="button" size="sm" variant="outline" onClick={() => void copy()}>
        {state === 'copied' ? 'Copied' : 'Copy'}
      </Button>
      {/* The button's own label says Copied; the region repeats it for a screen reader. */}
      <span
        role="status"
        className={state === 'failed' ? 'text-[11px] text-destructive' : 'sr-only'}
      >
        {state === 'copied' && 'Copied'}
        {state === 'failed' && 'Copy failed, select the text instead'}
      </span>
    </div>
  );
}

function AgentPrompt({ prompt }: { prompt: string }) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-xs font-medium text-foreground">
        Instructions for an AI agent
      </label>
      <textarea
        id={id}
        readOnly
        rows={8}
        value={prompt}
        className={`${MONO_BOX} block max-h-48 w-full resize-y overflow-y-auto`}
      />
      <CopyButton text={prompt} />
    </div>
  );
}

function Missing({ status }: ViewProps) {
  const problems = status.checks.filter((c) => c.status !== 'ok');
  const found = status.checks.filter((c) => c.status === 'ok').map((c) => c.title);
  return (
    <div className="space-y-4">
      <CheckList checks={problems} />
      {found.length > 0 && <Muted>Found: {found.join(', ')}.</Muted>}
      {status.agentPrompt && <AgentPrompt prompt={status.agentPrompt} />}
      <RebuildButton label="Check again" />
    </div>
  );
}

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function Building({ status }: ViewProps) {
  const now = useNow();
  return (
    <div className="space-y-2">
      <Muted>
        Building the browser image. The first build downloads about 5 GB and can take several
        minutes.
        {status.startedAt !== null && (
          <span className="tabular-nums"> Running for {elapsedOf(status.startedAt, now)}.</span>
        )}
      </Muted>
      <LogTail log={status.log} />
    </div>
  );
}

function Ready({ status }: ViewProps) {
  const warnings = status.checks.filter((c) => c.status === 'warn');
  return (
    <div className="space-y-3">
      <Muted>Browser image ready.</Muted>
      <CheckList checks={warnings} withFix={false} />
    </div>
  );
}

function Failed({ status }: ViewProps) {
  return (
    <div className="space-y-2">
      <p className="break-all text-xs text-destructive">{status.error ?? 'The build failed.'}</p>
      <LogTail log={status.log} />
      <RebuildButton label="Retry" />
    </div>
  );
}

const VIEWS: Record<Status['state'], (props: ViewProps) => React.ReactNode> = {
  off: () => null,
  checking: () => <Muted>Checking this machine…</Muted>,
  missing: Missing,
  building: Building,
  ready: Ready,
  failed: Failed,
};

/** The saved container mode's check and build; an unsaved pick has neither yet. */
export function BrowserContainerStatus({ draftMode }: { draftMode: BrowserContainerMode }) {
  const savedMode = useSettings().data?.browserContainer;
  const status = useBrowserContainer().data;
  if (savedMode === undefined) return null;
  if (draftMode !== savedMode) {
    return <Muted>Save to check this machine and build the browser image.</Muted>;
  }
  if (!status) return null;
  const View = VIEWS[status.state];
  return <View status={status} />;
}
