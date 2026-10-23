import { useMutation } from '@tanstack/react-query';
import { BOT_BYPASS_MODES, type BotBypassMode } from '@postingwatch/core/bot-bypass-modes';
import { fetchMonitors } from '../api';
import type { MonitorList, Settings } from '../api';
import { Check, Field, Section } from '../components/settings-fields';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';

export type SetSetting = <K extends keyof Settings>(key: K, value: Settings[K]) => void;

interface PanelProps {
  draft: Settings;
  set: SetSetting;
}

type NumberKey = { [K in keyof Settings]: Settings[K] extends number ? K : never }[keyof Settings];
type TextKey = { [K in keyof Settings]: string extends Settings[K] ? K : never }[keyof Settings];
type FlagKey = { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings];

const RESTART = 'Applies at the next start of PostingWatch.';

const MODE_LABELS: Record<BotBypassMode, string> = {
  off: 'leave it: the site counts as blocked for the run',
  auto: 'let the sidecar click it, then wait for you',
  manual: 'front the tab and wait for you',
};

const toMode = (raw: string): BotBypassMode =>
  BOT_BYPASS_MODES.find((mode) => mode === raw) ?? 'auto';

function NumberField({
  draft,
  set,
  field,
  label,
  hint,
  min = 0,
  max,
}: PanelProps & { field: NumberKey; label: string; hint?: string; min?: number; max?: number }) {
  return (
    <Field label={label} hint={hint}>
      <Input
        type="number"
        min={min}
        max={max}
        value={draft[field]}
        onChange={(e) => set(field, Number(e.target.value))}
      />
    </Field>
  );
}

function TextField({
  draft,
  set,
  field,
  label,
  hint,
  placeholder,
  required,
}: PanelProps & {
  field: TextKey;
  label: string;
  hint?: string;
  placeholder?: string;
  required?: boolean;
}) {
  return (
    <Field label={label} hint={hint}>
      <Input
        spellCheck={false}
        placeholder={placeholder}
        required={required}
        value={draft[field]}
        onChange={(e) => set(field, e.target.value)}
      />
    </Field>
  );
}

function FlagField({ draft, set, field, label }: PanelProps & { field: FlagKey; label: string }) {
  return <Check label={label} checked={draft[field]} onChange={(v) => set(field, v)} />;
}

/** What xrandr listed on the API's machine, each a click away from the field, or why it listed nothing. */
function MonitorNames({
  list,
  error,
  onPick,
}: {
  list: MonitorList | undefined;
  error: Error | null;
  onPick: (name: string) => void;
}) {
  if (error) return <span className="text-[11px] text-destructive">{error.message}</span>;
  if (!list) return null;
  return (
    <>
      {list.monitors.map((m) => (
        <Button
          key={m.name}
          type="button"
          size="sm"
          variant="outline"
          onClick={() => onPick(m.name)}
        >
          {m.index}: {m.name} ({m.width}×{m.height})
        </Button>
      ))}
      {list.note && <span className="text-[11px] text-muted-foreground">{list.note}</span>}
    </>
  );
}

function MonitorField(p: PanelProps) {
  const monitors = useMutation({ mutationFn: fetchMonitors });
  return (
    <div className="space-y-1">
      <TextField
        {...p}
        field="searchMonitor"
        label="Monitor"
        hint="Where the Google sweep window opens: a name from the list, or its number. Linux with an X server only. Hyprland places it by its own window rule, and Windows and macOS open it where you last left it."
      />
      <div className="flex flex-wrap items-center gap-2">
        {/* type="button": inside the form, a plain button would submit it and save. */}
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={monitors.isPending}
          onClick={() => monitors.mutate()}
        >
          {monitors.isPending ? 'Looking…' : 'Identify monitors'}
        </Button>
        <MonitorNames
          list={monitors.data}
          error={monitors.error}
          onPick={(name) => p.set('searchMonitor', name)}
        />
      </div>
    </div>
  );
}

/** The keys that reached the process from .env until 2026-10-09, grouped as that file had them. */
export function AdvancedSettings(p: PanelProps) {
  return (
    <>
      <Section title="Fetch run">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <NumberField {...p} field="scrapeWorkers" label="Sites in parallel" min={1} max={20} />
          <NumberField {...p} field="fetchWorkers" label="Tabs per site" min={1} max={20} />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <NumberField
            {...p}
            field="maxDetailFetches"
            label="Detail pages per site"
            hint="Per run, newest listed first."
            min={1}
            max={10_000}
          />
          <NumberField
            {...p}
            field="maxExtractChars"
            label="Page text kept (chars)"
            hint="For the keyword checks; wider than what the model reads."
            min={1_000}
            max={1_000_000}
          />
        </div>
        <NumberField
          {...p}
          field="seenTtlDays"
          label="Remember a URL for (days)"
          hint="Every URL the fetcher has seen is kept, so a posting is never read or sent twice. One no board has listed for this many days is forgotten, its job with it once no URL is left, and is read as new if it comes back. 0 = ten times the max age."
          max={3650}
        />
      </Section>

      <Section title="ATS boards">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <NumberField
            {...p}
            field="atsBoardsPerRun"
            label="Boards per run"
            hint="Least recently read first. 0 = every board."
            max={100_000}
          />
          <NumberField
            {...p}
            field="atsBoardConcurrency"
            label="Requests per provider"
            hint="For the providers publishing no limit."
            min={1}
            max={50}
          />
          <NumberField
            {...p}
            field="atsBoardMaxMisses"
            label="404s before a board is dropped"
            hint="A network error never counts."
            min={1}
            max={100}
          />
        </div>
      </Section>

      <Section title="Browser">
        <TextField
          {...p}
          field="browserPath"
          label="Browser binary"
          hint="A Chromium browser to launch in place of Brave. Blank looks for Brave."
          placeholder="/usr/bin/chromium"
        />
        <TextField
          {...p}
          field="chromeUserDataDir"
          label="Profile folder"
          hint="Blank is data/browser-profile. Your own Brave profile reuses its logins; close it first."
        />
        <TextField
          {...p}
          field="chromeCdpUrl"
          label="Attach to a browser at"
          hint="A browser already listening here is used as it is; unreachable, one is launched."
        />
        <TextField
          {...p}
          field="windowClass"
          label="Window class"
          hint="One class for every browser PostingWatch launches, for a compositor rule. Blank keeps each browser's own."
        />
      </Section>

      <Section title="Google sweep browser">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <TextField
            {...p}
            field="searchCdpUrl"
            label="Sweep browser at"
            hint="Used as it is when one already listens here."
          />
          <NumberField {...p} field="searchLaunchPort" label="Launch port" min={1} max={65_535} />
        </div>
        <TextField
          {...p}
          field="searchUserDataDir"
          label="Sweep profile folder"
          hint="A throwaway profile, never your login. Blank is data/google-profile."
        />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <NumberField
            {...p}
            field="searchProfileCount"
            label="Profiles to rotate"
            hint="1 = no rotation."
            min={1}
            max={50}
          />
          <NumberField
            {...p}
            field="searchesPerProfile"
            label="Result pages per profile"
            hint="Before the sweep rotates; jittered down to 3."
            min={1}
            max={100}
          />
          <NumberField
            {...p}
            field="searchDiskCacheMb"
            label="Disk cache (MB)"
            hint="0 = Chromium's default."
            max={100_000}
          />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <MonitorField {...p} />
          <TextField {...p} field="searchWindowPosition" label="Position (x,y)" />
          <TextField {...p} field="searchWindowSize" label="Size (w,h)" />
        </div>
      </Section>

      <Section title="Captchas">
        <Field label="On a captcha" hint="Manual is the one place a fetch takes your focus.">
          <select
            className="h-8 w-full rounded-md border border-input bg-background px-2 text-sm"
            value={p.draft.botBypassMode}
            onChange={(e) => p.set('botBypassMode', toMode(e.target.value))}
          >
            {BOT_BYPASS_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {mode}: {MODE_LABELS[mode]}
              </option>
            ))}
          </select>
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <NumberField {...p} field="botManualTimeoutMs" label="Wait for you (ms)" />
          <NumberField {...p} field="botSettleTimeoutMs" label="Settle after a clear (ms)" />
        </div>
        <FlagField
          {...p}
          field="botFocusTab"
          label="Front the challenged tab and raise its window"
        />
      </Section>

      <Section title="Model">
        <TextField
          {...p}
          field="openrouterUrl"
          label="API URL"
          hint="OpenRouter, or the base URL of any OpenAI-compatible API."
          required
        />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <NumberField {...p} field="llmTimeoutMs" label="Call timeout (ms)" min={1_000} />
          <NumberField
            {...p}
            field="llmMaxPageChars"
            label="Page text per call (chars)"
            hint="Each one is billed."
            min={1_000}
            max={1_000_000}
          />
          <NumberField {...p} field="llmRetryMs" label="Retry an unanswered job after (ms)" />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <NumberField
            {...p}
            field="classifyWorkers"
            label="Postings classified at once"
            hint={RESTART}
            min={1}
            max={50}
          />
          <NumberField
            {...p}
            field="relevanceMinChars"
            label="Min page text for the model (chars)"
            hint="A shorter page is kept unread; the other checks still apply."
            max={100_000}
          />
        </div>
      </Section>

      <Section title="Language and places">
        <FlagField
          {...p}
          field="checkLanguageRequirements"
          label="Drop a posting that requires a language outside the allowed ones"
        />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <NumberField
            {...p}
            field="languageDetectChars"
            label="Text fed to the language detector (chars)"
            min={100}
            max={100_000}
          />
          <NumberField
            {...p}
            field="languageMinChars"
            label="Detector boundary (chars)"
            hint="Shorter goes to cld3, longer to franc."
            max={100_000}
          />
        </div>
        <FlagField
          {...p}
          field="locationLlmFallback"
          label="Ask the model where a place the gazetteer cannot pin is"
        />
      </Section>

      <Section title="Duplicates and site health">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <NumberField
            {...p}
            field="simhashThreshold"
            label="Simhash distance"
            hint="Bits apart two postings may be and still count as one copy, 0 to 128."
            max={128}
          />
          <NumberField
            {...p}
            field="siteHealthZeroRuns"
            label="Empty runs before a handler is flagged"
            min={1}
            max={100}
          />
        </div>
      </Section>

      <Section title="Digest">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <NumberField
            {...p}
            field="notifyDebounceMs"
            label="Quiet period before the digest (ms)"
          />
          <NumberField
            {...p}
            field="fetchActiveTtlMs"
            label="A run holds the digest at most (ms)"
            hint="For a run that never reported its end."
          />
        </div>
      </Section>

      <Section title="API and storage">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <TextField
            {...p}
            field="apiHost"
            label="Bind address"
            hint={`0.0.0.0 lets a phone on the LAN in; the API has no auth. ${RESTART}`}
            required
          />
          <NumberField {...p} field="apiPort" label="Port" hint={RESTART} min={1} max={65_535} />
        </div>
        <TextField
          {...p}
          field="fetcherApiUrl"
          label="Fetcher submits to"
          hint="Blank is this API, on loopback."
        />
        <TextField
          {...p}
          field="dataDir"
          label="Data folder"
          hint={`The store, the logs and the browser profiles. Blank is data/ in the checkout. ${RESTART}`}
        />
        <div className="space-y-1">
          <FlagField
            {...p}
            field="portless"
            label="Also serve the dashboard at postingwatch.localhost:1355 (portless proxy)"
          />
          <span className="block text-[11px] leading-snug text-muted-foreground">{RESTART}</span>
        </div>
      </Section>
    </>
  );
}
