import { useEffect, useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { Link } from 'react-router';
import { fetchOptions, fetchSettings, saveSettings } from '../api';
import type { SecretKey, Settings, SettingsUpdate, SettingsView } from '../api';
import { JOBS_PATH } from '../routes';
import { ChipInput, type ChipInputProps } from '../components/ChipInput';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Textarea } from '../components/ui/textarea';

const WORK_TYPES = ['remote', 'hybrid', 'on-site'] as const;

const SECRET_FIELDS: SecretKey[] = ['openrouterApiKey', 'telegramBotToken', 'smtpPass'];

type Draft = Settings;

const MONTHS_PER_YEAR = 12;

const toDraft = (view: SettingsView): Draft => ({ ...view });

function toUpdate(draft: Draft, dirtySecrets: Set<SecretKey>): SettingsUpdate {
  const update: SettingsUpdate = { ...draft };
  // An untouched secret input is blank because the API never sent its value,
  // so leaving it in would clear a stored one.
  for (const key of SECRET_FIELDS) {
    if (!dirtySecrets.has(key)) delete update[key];
  }
  return update;
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-medium text-foreground">{label}</span>
      {children}
      {hint && <span className="block text-[11px] leading-snug text-muted-foreground">{hint}</span>}
    </label>
  );
}

function ChipField({ label, hint, ...chip }: { label: string; hint?: string } & ChipInputProps) {
  const id = useId();
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-xs font-medium text-foreground">
        {label}
      </label>
      <ChipInput id={id} {...chip} />
      {hint && <span className="block text-[11px] leading-snug text-muted-foreground">{hint}</span>}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3 border-t border-border pt-4 first:border-t-0 first:pt-0">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {title}
      </h3>
      {children}
    </section>
  );
}

function Check({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <label className="flex items-center gap-2 text-xs text-foreground">
      <input
        type="checkbox"
        className="h-3.5 w-3.5 accent-primary"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  );
}

export function SettingsPage() {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [dirtySecrets, setDirtySecrets] = useState<Set<SecretKey>>(new Set());
  const [salaryYearly, setSalaryYearly] = useState(false);

  const settings = useQuery({
    queryKey: ['settings'],
    queryFn: fetchSettings,
    refetchOnWindowFocus: false,
  });
  // Suggestions only: the form is usable before they land, so it never waits.
  const options = useQuery({
    queryKey: ['options'],
    queryFn: fetchOptions,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  }).data;
  const view = settings.data;

  const save = useMutation({
    mutationFn: (update: SettingsUpdate) => saveSettings(update),
    onSuccess: (saved) => {
      queryClient.setQueryData(['settings'], saved);
      // MAX_AGE_DAYS is the list's default window, so the list and its tab
      // labels are stale the moment it changes.
      void queryClient.invalidateQueries({ queryKey: ['health'] });
      void queryClient.invalidateQueries({ queryKey: ['jobs'] });
      void queryClient.invalidateQueries({ queryKey: ['counts'] });
    },
  });

  // Seeded only while there is no draft, so a refetch landing mid-edit cannot
  // throw away what has been typed.
  useEffect(() => {
    if (!draft && view) setDraft(toDraft(view));
  }, [draft, view]);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    // The "Saved" note belongs to the values that were saved, not to these.
    if (save.isSuccess) save.reset();
    setDraft((d) => (d ? { ...d, [key]: value } : d));
  };

  const setSecret = (key: SecretKey, value: string) => {
    setDirtySecrets((s) => new Set(s).add(key));
    set(key, value);
  };

  const toggleWorkType = (type: (typeof WORK_TYPES)[number], on: boolean) =>
    setDraft((d) =>
      d
        ? { ...d, workTypes: on ? [...d.workTypes, type] : d.workTypes.filter((t) => t !== type) }
        : d,
    );

  const salaryShown = draft
    ? salaryYearly
      ? draft.minMonthlySalaryUsd * MONTHS_PER_YEAR
      : draft.minMonthlySalaryUsd
    : 0;

  const setSalary = (shown: number) =>
    set('minMonthlySalaryUsd', salaryYearly ? Math.round(shown / MONTHS_PER_YEAR) : shown);

  const secretPlaceholder = (key: SecretKey) =>
    view?.secretsSet?.[key] ? 'stored — type to replace' : 'not set';

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(e) => {
        e.preventDefault();
        if (draft) save.mutate(toUpdate(draft, dirtySecrets));
      }}
    >
      <header className="flex shrink-0 items-center gap-4 border-b border-border px-6 py-3">
        <Link
          to={JOBS_PATH}
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Jobs
        </Link>
        <h1 className="text-sm font-semibold text-foreground">Settings</h1>
        <span className="text-[11px] text-muted-foreground">
          Saved to settings.jsonc and applied live; the fetcher picks its own up next run
        </span>
      </header>

      <div className="mx-auto w-full max-w-3xl flex-1 space-y-5 overflow-y-auto px-6 py-5">
        {!draft && <p className="py-8 text-center text-muted-foreground">Loading…</p>}

        {draft && (
          <>
            <Section title="Filtering">
              <div className="grid grid-cols-2 gap-3">
                <Field label="Max age (days)" hint="0 keeps every posting.">
                  <Input
                    type="number"
                    min={0}
                    value={draft.maxAgeDays}
                    onChange={(e) => set('maxAgeDays', Number(e.target.value))}
                  />
                </Field>
                <Field
                  label="Min salary (USD)"
                  hint="Only drops a stated pay below it. 0 disables."
                >
                  <div className="flex gap-2">
                    <Input
                      type="number"
                      min={0}
                      value={salaryShown}
                      onChange={(e) => setSalary(Number(e.target.value))}
                    />
                    <select
                      className="h-8 rounded-md border border-input bg-background px-2 text-sm"
                      value={salaryYearly ? 'yearly' : 'monthly'}
                      onChange={(e) => setSalaryYearly(e.target.value === 'yearly')}
                    >
                      <option value="monthly">/ month</option>
                      <option value="yearly">/ year</option>
                    </select>
                  </div>
                </Field>
              </div>

              <Field label="Work types" hint="Empty accepts any.">
                <div className="flex gap-4 pt-1">
                  {WORK_TYPES.map((type) => (
                    <Check
                      key={type}
                      label={type}
                      checked={draft.workTypes.includes(type)}
                      onChange={(on) => toggleWorkType(type, on)}
                    />
                  ))}
                </div>
              </Field>

              <Field
                label="Remote scope: min locations"
                hint="Regions a limited posting must name to count as cross-border."
              >
                <Input
                  type="number"
                  min={0}
                  value={draft.remoteScopeMinLocations}
                  onChange={(e) => set('remoteScopeMinLocations', Number(e.target.value))}
                />
              </Field>

              <div className="space-y-1">
                <Check
                  label="Show likely ghost jobs as dropped"
                  checked={draft.ghostAsDropped}
                  onChange={(v) => set('ghostAsDropped', v)}
                />
                <span className="block text-[11px] leading-snug text-muted-foreground">
                  On, a likely ghost reads as dropped and is never notified. Off, it keeps its
                  status and carries a chip. The Ghost tab lists it either way.
                </span>
              </div>
            </Section>

            <Section title="Keywords and locations">
              <ChipField
                label="Keywords"
                hint="An entry must match at least one."
                value={draft.keywords}
                onChange={(next) => set('keywords', next)}
                placeholder="react, typescript…"
              />
              <ChipField
                label="Google search keywords"
                hint="Quoted and ORed together for the ATS sweep."
                value={draft.googleSearchKeywords}
                onChange={(next) => set('googleSearchKeywords', next)}
              />
              <ChipField
                label="Stop words"
                hint="Rejects a title holding one, at start-of-word."
                value={draft.stopWords}
                onChange={(next) => set('stopWords', next)}
              />
              <ChipField
                label="Blacklisted companies"
                hint="Dropped before dedup. Suggests every company on record; anything else can be typed."
                value={draft.blacklistedCompanies}
                onChange={(next) => set('blacklistedCompanies', next)}
                options={options?.companies}
              />
              <ChipField
                label="Allowed languages"
                hint="Only what the detectors can name. Empty disables the check."
                value={draft.allowedLanguages}
                onChange={(next) => set('allowedLanguages', next)}
                options={options?.languages}
                allowCustom={false}
              />
              <ChipField
                label="Allowed locations"
                hint="Where you can work from: hybrid and on-site jobs must name one."
                value={draft.allowedLocations}
                onChange={(next) => set('allowedLocations', next)}
                options={options?.locations}
              />
              <ChipField
                label="Excluded locations"
                hint="Matched against the location the classifier detected."
                value={draft.excludedLocations}
                onChange={(next) => set('excludedLocations', next)}
                options={options?.locations}
              />
            </Section>

            <Section title="Classifier">
              <Field
                label="OpenRouter API key"
                hint="Blank disables the paid route; the classifier falls back to local."
              >
                <Input
                  type="password"
                  autoComplete="off"
                  placeholder={secretPlaceholder('openrouterApiKey')}
                  value={draft.openrouterApiKey}
                  onChange={(e) => setSecret('openrouterApiKey', e.target.value)}
                />
              </Field>
              <Field
                label="Merged prompt"
                hint="One prompt per job answering every gate. A backtick cannot be saved here — .env cannot quote it."
              >
                <Textarea
                  rows={6}
                  className="font-mono text-[11px]"
                  value={draft.mergedPrompt}
                  onChange={(e) => set('mergedPrompt', e.target.value)}
                />
              </Field>
            </Section>

            <Section title="Telegram">
              <Check
                label="Send jobs to Telegram"
                checked={draft.telegramEnabled}
                onChange={(v) => set('telegramEnabled', v)}
              />
              <div className="grid grid-cols-2 gap-3">
                <Field label="Bot token">
                  <Input
                    type="password"
                    autoComplete="off"
                    placeholder={secretPlaceholder('telegramBotToken')}
                    value={draft.telegramBotToken}
                    onChange={(e) => setSecret('telegramBotToken', e.target.value)}
                  />
                </Field>
                <Field label="Chat id">
                  <Input
                    value={draft.telegramChatId}
                    onChange={(e) => set('telegramChatId', e.target.value)}
                  />
                </Field>
              </div>
            </Section>

            <Section title="Email">
              <Check
                label="Send the digest by email"
                checked={draft.emailEnabled}
                onChange={(v) => set('emailEnabled', v)}
              />
              <div className="grid grid-cols-2 gap-3">
                <Field label="To">
                  <Input value={draft.notifyTo} onChange={(e) => set('notifyTo', e.target.value)} />
                </Field>
                <Field label="From">
                  <Input
                    value={draft.notifyFrom}
                    onChange={(e) => set('notifyFrom', e.target.value)}
                  />
                </Field>
              </div>
              <div className="grid grid-cols-[1fr_6rem_auto] items-end gap-3">
                <Field label="SMTP host">
                  <Input value={draft.smtpHost} onChange={(e) => set('smtpHost', e.target.value)} />
                </Field>
                <Field label="Port">
                  <Input
                    type="number"
                    min={1}
                    max={65535}
                    value={draft.smtpPort}
                    onChange={(e) => set('smtpPort', Number(e.target.value))}
                  />
                </Field>
                <div className="pb-2">
                  <Check
                    label="TLS"
                    checked={draft.smtpSecure}
                    onChange={(v) => set('smtpSecure', v)}
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Field label="SMTP user">
                  <Input value={draft.smtpUser} onChange={(e) => set('smtpUser', e.target.value)} />
                </Field>
                <Field label="SMTP password">
                  <Input
                    type="password"
                    autoComplete="off"
                    placeholder={secretPlaceholder('smtpPass')}
                    value={draft.smtpPass}
                    onChange={(e) => setSecret('smtpPass', e.target.value)}
                  />
                </Field>
              </div>
            </Section>

            <Section title="Fetcher">
              <Check
                label="Human-like input (slower, fewer captchas)"
                checked={draft.humanInput}
                onChange={(v) => set('humanInput', v)}
              />
            </Section>
          </>
        )}
      </div>

      <footer className="flex shrink-0 items-center gap-3 border-t border-border px-6 py-3">
        {save.error && (
          <span className="text-xs text-destructive">{(save.error as Error).message}</span>
        )}
        {settings.error && (
          <span className="text-xs text-destructive">{(settings.error as Error).message}</span>
        )}
        {save.isSuccess && <span className="text-xs text-muted-foreground">Saved</span>}
        <div className="ml-auto flex gap-2">
          <Button type="button" variant="outline" asChild>
            <Link to={JOBS_PATH}>Back to jobs</Link>
          </Button>
          <Button type="submit" disabled={!draft || save.isPending}>
            {save.isPending ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </footer>
    </form>
  );
}
