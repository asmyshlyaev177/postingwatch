// Per browser, like the model-down dismissal: the API has no record of who declined the wizard.
const SKIPPED_KEY = 'postingwatch:setup-skipped';

export const isSetupSkipped = (): boolean => localStorage.getItem(SKIPPED_KEY) === '1';

export const markSetupSkipped = (): void => localStorage.setItem(SKIPPED_KEY, '1');
