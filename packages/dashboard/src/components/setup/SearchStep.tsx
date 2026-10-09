import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { parseAreaLines } from '@jobbot/core/area-lines';
import { DEFAULT_JOB_SITES } from '@jobbot/core/default-job-sites';
import {
  buildSiteUrls,
  renderJobSites,
  sitesForScope,
  type CatalogSite,
} from '@jobbot/core/job-site-catalog';
import { getSiteLines } from '@jobbot/core/job-site-lines';
import { searchQueries } from '@jobbot/core/search-match';
import { WORK_TYPES } from '@jobbot/core/work-types';
import { Link } from 'react-router';
import { fetchOptions, fetchSearchDraft, fetchSettings, saveSettings } from '../../api';
import type { SearchDraft, SettingsUpdate } from '../../api';
import { JOBS_PATH } from '../../routes';
import { LineCommentTextarea } from '../LineCommentTextarea';
import {
  Check,
  ChipField,
  Field,
  FieldGroup,
  SearchMatchSelect,
  Section,
} from '../settings-fields';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Textarea } from '../ui/textarea';

// Shown as text, not a placeholder: an example to edit beats a blank box to fill.
const BRIEF_EXAMPLE = `Senior React and TypeScript developer, about 8 years in. Remote only, from Lisbon; happy with hybrid in Lisbon too. English and Portuguese. At least 5,000 USD a month. No agencies, no junior roles, no Angular shops.`;

// The route asks for a brief of this length; the button says so before a 400 would.
const BRIEF_MIN_CHARS = 20;

const siteKey = (site: CatalogSite): string => site.host;

/** What the save sends: the draft's fields, and the ticked boards when they are to replace the sites. */
function toUpdate(
  draft: SearchDraft,
  sites: CatalogSite[],
  replaceSites: boolean,
  days: number | undefined,
): SettingsUpdate {
  const { siteScope: _scope, ...fields } = draft;
  const queries = searchQueries(draft.googleSearchKeywords, draft.googleSearchMatch);
  return replaceSites ? { ...fields, jobSites: renderJobSites(sites, queries, days) } : fields;
}

/** Whether the stored job sites are still the shipped list, which searches for React. */
const hasShippedSites = (jobSites: string | undefined): boolean =>
  jobSites !== undefined && jobSites.trim() === DEFAULT_JOB_SITES.trim();

/** The brief, the draft the model made of it, and the boards that fit: saved as one update. */
export function SearchStep({ onDone }: { onDone: () => void }) {
  const queryClient = useQueryClient();
  const [brief, setBrief] = useState(BRIEF_EXAMPLE);
  const [draft, setDraft] = useState<SearchDraft | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  // Until the box is touched: the shipped sites are replaced, a list tuned by hand is kept.
  const [replaceChoice, setReplaceChoice] = useState<boolean | null>(null);

  const stored = useQuery({ queryKey: ['settings'], queryFn: fetchSettings }).data;
  const options = useQuery({
    queryKey: ['options'],
    queryFn: fetchOptions,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  }).data;

  const generate = useMutation({
    mutationFn: (text: string) => fetchSearchDraft(text),
    onSuccess: (next) => {
      setDraft(next);
      setTicked(
        new Set(
          sitesForScope(next.siteScope)
            .filter((s) => s.ticked)
            .map(siteKey),
        ),
      );
    },
  });

  const save = useMutation({
    mutationFn: (update: SettingsUpdate) => saveSettings(update),
    onSuccess: (saved) => {
      queryClient.setQueryData(['settings'], saved);
      void queryClient.invalidateQueries({ queryKey: ['health'] });
      void queryClient.invalidateQueries({ queryKey: ['jobs'] });
      void queryClient.invalidateQueries({ queryKey: ['counts'] });
      onDone();
    },
  });

  const set = <K extends keyof SearchDraft>(key: K, value: SearchDraft[K]) =>
    setDraft((d) => (d ? { ...d, [key]: value } : d));

  const toggleWorkType = (type: (typeof WORK_TYPES)[number], on: boolean) =>
    setDraft((d) =>
      d
        ? { ...d, workTypes: on ? [...d.workTypes, type] : d.workTypes.filter((t) => t !== type) }
        : d,
    );

  const toggleSite = (key: string, on: boolean) =>
    setTicked((s) => {
      const next = new Set(s);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });

  const shippedSites = hasShippedSites(stored?.jobSites);
  const replaceSites = replaceChoice ?? shippedSites;
  const storedSiteCount = getSiteLines(stored?.jobSites ?? '').length;
  const sites = draft ? sitesForScope(draft.siteScope) : [];
  const titles = draft?.googleSearchKeywords ?? [];
  // What each board is searched for: a title at a time, or all of them as one search.
  const queries = draft ? searchQueries(titles, draft.googleSearchMatch) : [];
  // Each board's day filter follows the age window the install keeps, as its own list does.
  const days = stored?.maxAgeDays;
  const areaLabels = parseAreaLines(draft?.areas ?? '').map((a) => a.label);
  // A relevant area the areas no longer name matches nothing, and every posting would be dropped.
  const staleRelevantAreas = (draft?.relevantAreas ?? []).filter(
    (area) => !areaLabels.includes(area.trim().toLowerCase()),
  );
  const tickedSites = sites.filter((site) => ticked.has(siteKey(site)));
  const noBoardTicked = replaceSites && tickedSites.length === 0;
  const canSave =
    titles.length > 0 && staleRelevantAreas.length === 0 && !noBoardTicked && !save.isPending;

  return (
    <div className="space-y-4">
      <Field
        label="Describe the job you are looking for"
        hint="Role and stack, seniority, remote or not and from where, languages, a salary floor, and what to avoid. One model call drafts the filters below; everything stays editable."
      >
        <Textarea rows={8} value={brief} onChange={(e) => setBrief(e.target.value)} />
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant={draft ? 'outline' : 'default'}
          disabled={brief.trim().length < BRIEF_MIN_CHARS || generate.isPending}
          onClick={() => generate.mutate(brief.trim())}
        >
          {generate.isPending && (
            <Loader2 aria-hidden className="mr-1.5 h-3.5 w-3.5 animate-spin" />
          )}
          {generate.isPending ? 'Drafting…' : draft ? 'Draft again' : 'Draft the settings'}
        </Button>
        {generate.error && (
          <span className="text-[11px] text-destructive">{generate.error.message}</span>
        )}
        <Link
          to={JOBS_PATH}
          className="ml-auto text-xs text-muted-foreground hover:text-foreground"
        >
          Keep the current settings
        </Link>
      </div>

      {draft && (
        <>
          <p
            role="status"
            className="rounded-md border border-yellow-300 bg-yellow-100 px-3 py-2 text-xs leading-snug text-yellow-900"
          >
            Check every value below before saving. The model drafted them from your description and
            can get a title, a place, a stop word or the pay floor wrong; edit anything that is not
            what you want.
          </p>
          <Section title="Search">
            <FieldGroup>
              <ChipField
                label="Search keywords"
                hint="The job titles to search for, one to three. Every board is searched for each of them; skills and technologies go under Keywords."
                value={draft.googleSearchKeywords}
                onChange={(next) => set('googleSearchKeywords', next)}
              />
              {titles.length === 0 && (
                <span className="block text-[11px] text-destructive">
                  A job title is needed: the boards are searched for it.
                </span>
              )}
              <SearchMatchSelect
                value={draft.googleSearchMatch}
                onChange={(next) => set('googleSearchMatch', next)}
              />
            </FieldGroup>
            <ChipField
              label="Keywords"
              hint="A posting must hold as many of these as Settings → Filtering asks; spellings of one count once."
              value={draft.keywords}
              onChange={(next) => set('keywords', next)}
            />
            <ChipField
              label="Stop words"
              hint="A title holding one of these as a whole word is rejected."
              value={draft.stopWords}
              onChange={(next) => set('stopWords', next)}
            />
          </Section>

          <Section title="Role areas">
            <FieldGroup>
              <Field
                label="Areas"
                hint="One per line as label: what belongs to it, tried in this order; the first that fits wins."
              >
                <LineCommentTextarea
                  rows={8}
                  spellCheck={false}
                  className="font-mono text-[11px]"
                  value={draft.areas}
                  onChange={(next) => set('areas', next)}
                />
              </Field>
              <ChipField
                label="Relevant areas"
                hint="The areas a posting must fall into."
                value={draft.relevantAreas}
                onChange={(next) => set('relevantAreas', next)}
                options={areaLabels}
                allowCustom={false}
              />
              {staleRelevantAreas.map((area) => (
                <span key={area} className="block text-[11px] text-destructive">
                  {area} is not one of the areas above, so nothing would match it.
                </span>
              ))}
            </FieldGroup>
          </Section>

          <Section title="Where and how">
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
            <FieldGroup>
              <ChipField
                label="Allowed locations"
                hint="Where you can work from: hybrid and on-site jobs must name one."
                value={draft.allowedLocations}
                onChange={(next) => set('allowedLocations', next)}
                options={options?.locations}
              />
              <ChipField
                label="Excluded locations"
                hint="A posting the classifier places here is dropped."
                value={draft.excludedLocations}
                onChange={(next) => set('excludedLocations', next)}
                options={options?.locations}
              />
            </FieldGroup>
            <ChipField
              label="Languages"
              hint="The languages you can work in. A posting written in another language is dropped, and so is one that requires another while that check is on under Settings → Advanced. Only what the detectors can name; empty disables both."
              value={draft.allowedLanguages}
              onChange={(next) => set('allowedLanguages', next)}
              options={options?.languages}
              allowCustom={false}
            />
            <Field
              label="Min salary (USD a month)"
              hint="Only drops a stated pay below it. 0 disables."
            >
              <Input
                type="number"
                min={0}
                value={draft.minMonthlySalaryUsd}
                onChange={(e) => set('minMonthlySalaryUsd', Number(e.target.value))}
              />
            </Field>
          </Section>

          <Section title="Job sites">
            <Check
              label="Set the job sites to the boards below"
              checked={replaceSites}
              onChange={setReplaceChoice}
            />
            <p className="text-[11px] text-muted-foreground">
              {replaceSites
                ? `They take the place of the ${storedSiteCount} sites stored now${shippedSites ? ', the shipped list, which searches for React' : ''}. The boards that pass most postings are ticked; tick more here, or add sites later under Settings → Sites. Each board is listed once per search (${queries.join(', ')}).`
                : `The ${storedSiteCount} job sites stored now stay as they are; the keywords and areas above still apply to what they find.`}
            </p>
            {noBoardTicked && (
              <span className="block text-[11px] text-destructive">
                Tick at least one board, or keep the current job sites.
              </span>
            )}
            {replaceSites && (
              <ul className="space-y-2">
                {sites.map((site) => {
                  const urls = buildSiteUrls(site, queries, days);
                  return (
                    <li key={siteKey(site)} className="space-y-0.5">
                      <Check
                        label={site.host}
                        checked={urls.length > 0 && ticked.has(siteKey(site))}
                        onChange={(on) => toggleSite(siteKey(site), on)}
                      />
                      <span className="block break-all pl-[1.375rem] text-[11px] text-muted-foreground">
                        {site.note ? `${site.note} ` : ''}
                        {urls.length > 0
                          ? urls.map((url) => (
                              <span key={url} className="block">
                                {url}
                              </span>
                            ))
                          : 'Needs a job title in Latin letters.'}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </Section>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              disabled={!canSave}
              onClick={() => save.mutate(toUpdate(draft, tickedSites, replaceSites, days))}
            >
              {save.isPending ? 'Saving…' : 'Save and finish'}
            </Button>
            {save.error && (
              <span className="text-[11px] text-destructive">{save.error.message}</span>
            )}
          </div>
        </>
      )}
    </div>
  );
}
