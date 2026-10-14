import { useEffect, useState } from 'react';
import { parseAreaLines } from '@postingwatch/core/area-lines';
import type { WORK_TYPES } from '@postingwatch/core/work-types';
import type { SecretKey, Settings, SettingsUpdate, SettingsView } from '../api';
import { useSaveSettings, useSettings } from './useSettings';

export type Draft = Settings;
export type SetSetting = <K extends keyof Draft>(key: K, value: Draft[K]) => void;
type WorkType = (typeof WORK_TYPES)[number];

const SECRET_FIELDS: SecretKey[] = ['openrouterApiKey', 'telegramBotToken', 'smtpPass'];

const MONTHS_PER_YEAR = 12;

const toDraft = (view: SettingsView): Draft => ({ ...view });

/** The form's save; `SearchStep` has its own, which renders boards into job sites instead. */
export function toSettingsUpdate(draft: Draft, dirtySecrets: Set<SecretKey>): SettingsUpdate {
  const update: SettingsUpdate = { ...draft };
  // An untouched secret input is blank because the API never sent its value,
  // so leaving it in would clear a stored one.
  for (const key of SECRET_FIELDS) {
    if (!dirtySecrets.has(key)) delete update[key];
  }
  return update;
}

export const toggledWorkTypes = (workTypes: WorkType[], type: WorkType, on: boolean): WorkType[] =>
  on ? [...workTypes, type] : workTypes.filter((t) => t !== type);

export const areaLabelsOf = (areas: string): string[] => parseAreaLines(areas).map((a) => a.label);

/** A relevant area the areas no longer name matches nothing, silently, so the forms say so. */
export const staleRelevantAreasOf = (relevantAreas: string[], areaLabels: string[]): string[] =>
  relevantAreas.filter((area) => !areaLabels.includes(area.trim().toLowerCase()));

function useSalaryUnit(draft: Draft | null, set: SetSetting) {
  const [salaryYearly, setSalaryYearly] = useState(false);
  const monthly = draft?.minMonthlySalaryUsd ?? 0;
  const salaryShown = salaryYearly ? monthly * MONTHS_PER_YEAR : monthly;
  const setSalary = (shown: number) =>
    set('minMonthlySalaryUsd', salaryYearly ? Math.round(shown / MONTHS_PER_YEAR) : shown);
  return { salaryYearly, setSalaryYearly, salaryShown, setSalary };
}

/** The settings form's state: the stored view, the draft edited over it, and the save. */
export function useSettingsDraft() {
  const settings = useSettings();
  const save = useSaveSettings();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [dirtySecrets, setDirtySecrets] = useState<Set<SecretKey>>(new Set());
  const view = settings.data;

  // Seeded only while there is no draft, so a refetch landing mid-edit cannot
  // throw away what has been typed.
  useEffect(() => {
    if (!draft && view) setDraft(toDraft(view));
  }, [draft, view]);

  const set: SetSetting = (key, value) => {
    // The "Saved" note belongs to the values that were saved, not to these.
    if (save.isSuccess) save.reset();
    setDraft((d) => (d ? { ...d, [key]: value } : d));
  };

  const setSecret = (key: SecretKey, value: string) => {
    setDirtySecrets((s) => new Set(s).add(key));
    set(key, value);
  };

  const toggleWorkType = (type: WorkType, on: boolean) =>
    setDraft((d) => (d ? { ...d, workTypes: toggledWorkTypes(d.workTypes, type, on) } : d));

  const secretPlaceholder = (key: SecretKey) =>
    view?.secretsSet?.[key] ? 'stored — type to replace' : 'not set';

  const submit = () => {
    if (draft) save.mutate(toSettingsUpdate(draft, dirtySecrets));
  };

  const salary = useSalaryUnit(draft, set);
  return {
    settings,
    save,
    draft,
    dirtySecrets,
    set,
    setSecret,
    toggleWorkType,
    secretPlaceholder,
    submit,
    ...salary,
  };
}
