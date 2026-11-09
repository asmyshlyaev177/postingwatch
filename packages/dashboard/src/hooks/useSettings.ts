import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchOptions, fetchSettings, patchSettingsList, saveSettings } from '../api';
import type { HealthAnswer, SettingsListEdit, SettingsUpdate } from '../api';
import { BROWSER_CONTAINER_KEY } from './useBrowserContainer';

const SETTINGS_KEY = ['settings'] as const;

/** The stored settings, as every form reads them. */
export function useSettings() {
  // A form seeds its draft once, so a refetch on focus would only cost a request.
  return useQuery({ queryKey: SETTINGS_KEY, queryFn: fetchSettings, refetchOnWindowFocus: false });
}

/** Suggestions only: a form is usable before they land, so it never waits. */
export function useSettingsOptions() {
  return useQuery({
    queryKey: ['options'],
    queryFn: fetchOptions,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  }).data;
}

/** One PATCH for every form, and the one refresh a save owes the rest of the app. */
export function useSaveSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (update: SettingsUpdate) => saveSettings(update),
    onSuccess: (saved, update) => {
      queryClient.setQueryData(SETTINGS_KEY, saved);
      // The setup redirect reads health, and a refetch may still be out: a stored key is the proof.
      if (update.openrouterApiKey) {
        queryClient.setQueryData<HealthAnswer>(['health'], (h) =>
          h && !h.starting ? { ...h, needsSetup: false } : h,
        );
      }
      // MAX_AGE_DAYS is the list's default window, so the list and its tab
      // labels are stale the moment it changes.
      void queryClient.invalidateQueries({ queryKey: ['health'] });
      void queryClient.invalidateQueries({ queryKey: ['jobs'] });
      void queryClient.invalidateQueries({ queryKey: ['counts'] });
      // A save that turns the container on or changes its GPU starts a check on the API.
      void queryClient.invalidateQueries({ queryKey: BROWSER_CONTAINER_KEY });
    },
  });
}

/** Block or Unblock from a job's page. Pending until the open job is read again, so its button
 *  never shows the old state between the save and the job's new `blocks`. */
export function useEditSettingsList() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (edit: SettingsListEdit) => patchSettingsList(edit),
    onSuccess: async (saved) => {
      queryClient.setQueryData(SETTINGS_KEY, saved);
      void queryClient.invalidateQueries({ queryKey: ['jobs'] });
      void queryClient.invalidateQueries({ queryKey: ['counts'] });
      await queryClient.invalidateQueries({ queryKey: ['job'] });
    },
  });
}
