import {
  BROWSER_CONTAINER_MODES,
  parseBrowserContainerMode,
  type BrowserContainerMode,
} from '@postingwatch/core/browser-container-modes';
import { Field } from './settings-fields';

const CONTAINER_LABELS: Record<BrowserContainerMode, string> = {
  off: 'Brave on this desktop',
  nvidia: 'In a container, NVIDIA GPU',
  amd: 'In a container, AMD GPU',
  intel: 'In a container, Intel GPU',
};

export function BrowserContainerField({
  value,
  onChange,
}: {
  value: BrowserContainerMode;
  onChange: (mode: BrowserContainerMode) => void;
}) {
  return (
    <Field
      label="Where the browsers run"
      hint="Needs Docker. The container's browsers start logged out and show in a browser tab."
    >
      <select
        className="h-8 w-full rounded-md border border-input bg-background px-2 text-sm"
        value={value}
        onChange={(e) => onChange(parseBrowserContainerMode(e.target.value))}
      >
        {BROWSER_CONTAINER_MODES.map((mode) => (
          <option key={mode} value={mode}>
            {CONTAINER_LABELS[mode]}
          </option>
        ))}
      </select>
    </Field>
  );
}
