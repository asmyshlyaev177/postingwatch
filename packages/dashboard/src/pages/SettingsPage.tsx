import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useMutation } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { testModel } from '../api';
import type { ModelTestRequest, ModelTestResult } from '../api';
import { PAID_MODEL_NOTE, TESTED_MODELS } from '@postingwatch/core/tested-models';
import { isRegexEntry } from '@postingwatch/core/url-regex-entry';
import { WORK_TYPES } from '@postingwatch/core/work-types';
import { JOBS_PATH, SETTINGS_TABS, settingsTabOf, setupPath, type SettingsTab } from '../routes';
import { useSettingsOptions } from '../hooks/useSettings';
import { areaLabelsOf, staleRelevantAreasOf, useSettingsDraft } from '../hooks/useSettingsDraft';
import { SettingsTabList, SettingsTabPanel } from '../components/SettingsTabs';
import {
  Check,
  ChipField,
  Field,
  FieldGroup,
  SearchMatchSelect,
  Section,
} from '../components/settings-fields';
import { BrowserContainerField } from '../components/BrowserContainerField';
import { BrowserContainerStatus } from '../components/BrowserContainerStatus';
import { LineCommentTextarea } from '../components/LineCommentTextarea';
import { TelegramChannels } from '../components/TelegramChannels';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Textarea } from '../components/ui/textarea';
import { AdvancedSettings } from './AdvancedSettings';

/** The first field the browser will refuse the save over, in the order it checks them. */
function firstInvalidField(form: HTMLFormElement): Element | undefined {
  return Array.from(form.elements).find(
    (el) =>
      (el instanceof HTMLInputElement ||
        el instanceof HTMLTextAreaElement ||
        el instanceof HTMLSelectElement) &&
      el.willValidate &&
      !el.validity.valid,
  );
}

/** What the last press of Test connection learned, until the model or the key changes. */
function ModelTestOutcome({
  result,
  error,
}: {
  result: ModelTestResult | undefined;
  error: Error | null;
}) {
  const failure = error?.message ?? (result && !result.ok ? (result.error ?? 'failed') : null);
  if (failure) {
    return <span className="break-all text-[11px] text-destructive">{failure}</span>;
  }
  if (!result) return null;
  return (
    <span className="text-[11px] text-muted-foreground">
      Answered in {(result.ms / 1000).toFixed(1)} s.
    </span>
  );
}

export function SettingsPage() {
  const {
    settings,
    save,
    draft,
    dirtySecrets,
    set,
    setSecret,
    toggleWorkType,
    secretPlaceholder,
    submit,
    salaryYearly,
    setSalaryYearly,
    salaryShown,
    setSalary,
  } = useSettingsDraft();
  const options = useSettingsOptions();
  const [searchParams, setSearchParams] = useSearchParams();
  // Held here and mirrored to the URL: the router navigates in a transition,
  // which flushSync cannot hurry, and revealInvalid needs the tab shown at once.
  const [tab, setTab] = useState(() => settingsTabOf(searchParams.get('tab')));

  const scrollerRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLElement>(null);

  const selectTab = (next: SettingsTab) => {
    setTab(next);
    // The tabs share one scroller: a new tab starts at its top, just under the stuck tab bar.
    const scroller = scrollerRef.current;
    if (scroller) {
      scroller.scrollTop = Math.min(scroller.scrollTop, headerRef.current?.offsetHeight ?? 0);
    }
    setSearchParams(next === SETTINGS_TABS[0] ? {} : { tab: next }, { replace: true });
  };

  // The browser cannot focus an invalid field inside a hidden panel, so it would refuse
  // the save with nothing on screen to say why; this shows the field it reports.
  const revealInvalid = (form: HTMLFormElement) => {
    const owner = firstInvalidField(form)?.closest<HTMLElement>('[role="tabpanel"]')?.dataset.tab;
    if (owner && owner !== tab) flushSync(() => selectTab(settingsTabOf(owner)));
  };

  // Nothing saved: the model in the field, and the key typed beside it or else the stored one.
  const modelTest = useMutation({
    mutationFn: (request: ModelTestRequest) => testModel(request),
  });

  const areaLabels = areaLabelsOf(draft?.areas ?? '');
  const staleRelevantAreas = staleRelevantAreasOf(draft?.relevantAreas ?? [], areaLabels);

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onInvalidCapture={(e) => revealInvalid(e.currentTarget)}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {/* One full-width scroller, so the wheel works over the margins and the bar sits at the window edge.
          The gutter stays reserved, or the centred column shifts when a short tab loses the bar. */}
      <div ref={scrollerRef} className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
        <header
          ref={headerRef}
          className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border px-4 py-3 sm:px-6"
        >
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

        <nav className="sticky top-0 z-10 border-b border-border bg-background">
          <div className="mx-auto w-full max-w-3xl px-4 sm:px-6">
            <SettingsTabList active={tab} onSelect={selectTab} />
          </div>
        </nav>

        <div className="mx-auto w-full max-w-3xl px-4 py-5 sm:px-6">
          {!draft && <p className="py-8 text-center text-muted-foreground">Loading…</p>}

          {draft && (
            <>
              <SettingsTabPanel tab="main" active={tab}>
                <Section title="Limits">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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
                    <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1">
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
                </Section>

                <Section title="Languages and locations">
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
                </Section>

                <Section title="Browser">
                  <BrowserContainerField
                    value={draft.browserContainer}
                    onChange={(mode) => set('browserContainer', mode)}
                  />
                  <BrowserContainerStatus draftMode={draft.browserContainer} />
                </Section>
              </SettingsTabPanel>

              <SettingsTabPanel tab="filtering" active={tab}>
                <div className="flex flex-wrap items-center gap-3 rounded-md border border-primary/40 bg-primary/5 px-4 py-3">
                  <p className="min-w-0 flex-1 text-sm text-foreground">
                    Searching for something else? Describe it, and the model drafts the keywords,
                    areas and boards for it.
                  </p>
                  <Button size="sm" asChild>
                    <Link to={setupPath('search')}>Describe the search</Link>
                  </Button>
                </div>
                <Section title="Ghost jobs">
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
                  <FieldGroup>
                    <ChipField
                      label="Keywords"
                      hint="A posting must hold as many of these as the field below asks."
                      value={draft.keywords}
                      onChange={(next) => set('keywords', next)}
                      placeholder="react, typescript…"
                    />
                    <Field
                      label="Keywords a posting must hold"
                      hint="Distinct ones, in the title and page together. Spellings of one count once (React, react.js). 0 lets any posting through."
                    >
                      <Input
                        type="number"
                        min={0}
                        max={20}
                        value={draft.minKeywords}
                        onChange={(e) => set('minKeywords', Number(e.target.value))}
                      />
                    </Field>
                  </FieldGroup>
                  <FieldGroup>
                    <ChipField
                      label="Google search keywords"
                      hint="Job titles the Google ATS sweep and euremotejobs search for, and what the setup wizard fills into each board's search."
                      value={draft.googleSearchKeywords}
                      onChange={(next) => set('googleSearchKeywords', next)}
                    />
                    <SearchMatchSelect
                      value={draft.googleSearchMatch}
                      onChange={(next) => set('googleSearchMatch', next)}
                    />
                  </FieldGroup>
                  <ChipField
                    label="Stop words"
                    hint='Rejects a title holding one as a whole word: "Java" also rejects "Java/Kotlin", not "JavaScript".'
                    value={draft.stopWords}
                    onChange={(next) => set('stopWords', next)}
                  />
                </Section>

                <Section title="Role areas">
                  <FieldGroup>
                    <Field
                      label="Areas"
                      hint="One per line as label: what belongs to it, tried in this order: the first that fits wins, and a posting fitting none is other. A line starting with // is a note."
                    >
                      <LineCommentTextarea
                        rows={10}
                        spellCheck={false}
                        className="font-mono text-[11px]"
                        value={draft.areas}
                        onChange={(next) => set('areas', next)}
                      />
                    </Field>
                    <ChipField
                      label="Relevant areas"
                      hint="The areas a posting must fall into. Empty turns the relevance gate off."
                      value={draft.relevantAreas}
                      onChange={(next) => set('relevantAreas', next)}
                      options={areaLabels}
                      allowCustom={false}
                    />
                    {staleRelevantAreas.map((area) => (
                      <span key={area} className="block text-[11px] text-destructive">
                        {area} is not one of the areas above, so nothing will match it.
                      </span>
                    ))}
                    <Field
                      label="Min relevant share"
                      hint="Of the 100 points the model splits across the areas by duties, how many the relevant areas must hold together. 0 disables."
                    >
                      <Input
                        type="number"
                        min={0}
                        max={100}
                        value={draft.minRelevantShare}
                        onChange={(e) => set('minRelevantShare', Number(e.target.value))}
                      />
                    </Field>
                  </FieldGroup>
                </Section>

                <Section title="Companies and locations">
                  <ChipField
                    label="Blacklisted companies"
                    hint="Dropped before dedup. Suggests every company on record; anything else can be typed."
                    value={draft.blacklistedCompanies}
                    onChange={(next) => set('blacklistedCompanies', next)}
                    options={options?.companies}
                  />
                  <ChipField
                    label="Excluded from Google searches"
                    hint="Blacklisted names that fill Google's result pages; each is excluded from the sweep's queries. Google reads at most 32 words per query, so the blacklist cannot go in whole."
                    value={draft.googleExcludedCompanies}
                    onChange={(next) => set('googleExcludedCompanies', next)}
                    options={draft.blacklistedCompanies}
                  />
                  <ChipField
                    label="Blacklisted URLs"
                    hint="Links never fetched. A host covers its subdomains; a path narrows it, e.g. linkedin.com/posts; * stands for any text, e.g. */wp-content/uploads/*; re: starts a regular expression searched in host and path, e.g. re:/20\d\d/[01]\d/; in a shell list it goes last."
                    value={draft.blacklistedUrls}
                    onChange={(next) => set('blacklistedUrls', next)}
                    isVerbatim={isRegexEntry}
                  />
                  <ChipField
                    label="Excluded locations"
                    hint="Matched against the location the classifier detected."
                    value={draft.excludedLocations}
                    onChange={(next) => set('excludedLocations', next)}
                    options={options?.locations}
                  />
                </Section>
              </SettingsTabPanel>

              <SettingsTabPanel tab="ai" active={tab}>
                <Section title="Classifier">
                  <FieldGroup>
                    <Field
                      label="OpenRouter API key"
                      hint="Needed while the merged prompt is set; without it, postings wait in the queue."
                    >
                      <Input
                        type="password"
                        autoComplete="off"
                        placeholder={secretPlaceholder('openrouterApiKey')}
                        value={draft.openrouterApiKey}
                        onChange={(e) => {
                          modelTest.reset();
                          setSecret('openrouterApiKey', e.target.value);
                        }}
                      />
                    </Field>
                    <Field label="AI model" hint={PAID_MODEL_NOTE}>
                      <Input
                        spellCheck={false}
                        placeholder={TESTED_MODELS[0]}
                        value={draft.openrouterPaidModel}
                        onChange={(e) => {
                          modelTest.reset();
                          set('openrouterPaidModel', e.target.value);
                        }}
                      />
                    </Field>
                    <div className="flex flex-wrap items-center gap-2">
                      {/* type="button": inside the form, a plain button would submit it and save. */}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!draft.openrouterPaidModel.trim() || modelTest.isPending}
                        onClick={() =>
                          modelTest.mutate({
                            model: draft.openrouterPaidModel.trim(),
                            apiKey: dirtySecrets.has('openrouterApiKey')
                              ? draft.openrouterApiKey || undefined
                              : undefined,
                          })
                        }
                      >
                        {modelTest.isPending ? 'Testing…' : 'Test connection'}
                      </Button>

                      <ModelTestOutcome result={modelTest.data} error={modelTest.error} />
                    </div>
                  </FieldGroup>
                  <Field
                    label="Merged prompt"
                    hint="One prompt per job answering every gate. Blank turns the model gates off."
                  >
                    <Textarea
                      rows={20}
                      className="font-mono text-[11px]"
                      value={draft.mergedPrompt}
                      onChange={(e) => set('mergedPrompt', e.target.value)}
                    />
                  </Field>
                  <Field
                    label="Pre-screen model"
                    hint="Decision model asked before the main model; blank turns the pre-screen off"
                  >
                    <Input
                      value={draft.prescreenModel}
                      onChange={(e) => set('prescreenModel', e.target.value)}
                    />
                  </Field>
                  <Field
                    label="Extraction model"
                    hint="Names the job (title, company) on a careers page no board handler knows; blank keeps the page's own names"
                  >
                    <Input
                      value={draft.extractModel}
                      onChange={(e) => set('extractModel', e.target.value)}
                    />
                  </Field>
                  <Field
                    label="Pre-screen questions"
                    hint="One # section per question with YES:/NO: lines. Blank uses the shipped wording"
                  >
                    <Textarea
                      rows={20}
                      className="font-mono text-[11px]"
                      value={draft.prescreenPrompt}
                      onChange={(e) => set('prescreenPrompt', e.target.value)}
                    />
                  </Field>
                </Section>
              </SettingsTabPanel>

              <SettingsTabPanel tab="notifications" active={tab}>
                <Section title="Telegram">
                  <Check
                    label="Send jobs to Telegram"
                    checked={draft.telegramEnabled}
                    onChange={(v) => set('telegramEnabled', v)}
                  />
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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
                  <Check
                    label="Send each job as it passes, not one digest at the end"
                    checked={draft.telegramStreamEntries}
                    onChange={(v) => set('telegramStreamEntries', v)}
                  />
                </Section>

                <Section title="Email">
                  <Check
                    label="Send the digest by email"
                    checked={draft.emailEnabled}
                    onChange={(v) => set('emailEnabled', v)}
                  />
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Field label="To">
                      <Input
                        value={draft.notifyTo}
                        onChange={(e) => set('notifyTo', e.target.value)}
                      />
                    </Field>
                    <Field label="From">
                      <Input
                        value={draft.notifyFrom}
                        onChange={(e) => set('notifyFrom', e.target.value)}
                      />
                    </Field>
                  </div>
                  <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_6rem_auto]">
                    <Field label="SMTP host">
                      <Input
                        value={draft.smtpHost}
                        onChange={(e) => set('smtpHost', e.target.value)}
                      />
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
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Field label="SMTP user">
                      <Input
                        value={draft.smtpUser}
                        onChange={(e) => set('smtpUser', e.target.value)}
                      />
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
              </SettingsTabPanel>

              <SettingsTabPanel tab="sites" active={tab}>
                <Section title="Fetcher">
                  {/* A textarea, not a ChipInput like the other lists: a URL runs past any chip,
                  and a site is switched off and on more often than it is replaced. */}
                  <Field
                    label="Job sites"
                    hint="One listing page per line, walked by the next fetch run. The fetcher skips blank lines and lines starting with //; a note goes on a line of its own."
                  >
                    <LineCommentTextarea
                      rows={16}
                      wrap="off"
                      spellCheck={false}
                      className="font-mono text-[11px]"
                      value={draft.jobSites}
                      onChange={(next) => set('jobSites', next)}
                    />
                  </Field>
                  <TelegramChannels
                    jobSites={draft.jobSites}
                    onJobSitesChange={(next) => set('jobSites', next)}
                  />
                  <Check
                    label="Human-like input (slower, fewer captchas)"
                    checked={draft.humanInput}
                    onChange={(v) => set('humanInput', v)}
                  />
                </Section>
              </SettingsTabPanel>

              <SettingsTabPanel tab="advanced" active={tab}>
                <AdvancedSettings draft={draft} set={set} />
              </SettingsTabPanel>
            </>
          )}
        </div>
      </div>

      <footer className="flex shrink-0 flex-wrap items-center gap-3 border-t border-border px-4 py-3 sm:px-6">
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
