import type { KeyboardEvent, ReactNode } from 'react';
import { SETTINGS_TABS, type SettingsTab } from '../routes';
import { cn } from '../lib/utils';

const LABELS: Record<SettingsTab, string> = {
  main: 'Main',
  filtering: 'Filtering',
  ai: 'AI settings',
  notifications: 'Notifications',
  sites: 'Job sites',
  advanced: 'Advanced',
};

// The WAI-ARIA tabs pattern: the arrows wrap, Home and End jump to the ends.
const NEXT_INDEX: Partial<Record<string, (index: number, count: number) => number>> = {
  ArrowRight: (index, count) => (index + 1) % count,
  ArrowLeft: (index, count) => (index - 1 + count) % count,
  Home: () => 0,
  End: (_index, count) => count - 1,
};

const tabId = (tab: SettingsTab) => `settings-tab-${tab}`;
const panelId = (tab: SettingsTab) => `settings-panel-${tab}`;

export function SettingsTabList({
  active,
  onSelect,
}: {
  active: SettingsTab;
  onSelect: (tab: SettingsTab) => void;
}) {
  const handleKeyDown = (e: KeyboardEvent) => {
    const nextIndex = NEXT_INDEX[e.key];
    if (!nextIndex) return;
    e.preventDefault();
    const next = SETTINGS_TABS[nextIndex(SETTINGS_TABS.indexOf(active), SETTINGS_TABS.length)];
    onSelect(next);
    document.getElementById(tabId(next))?.focus();
  };

  return (
    <div
      role="tablist"
      aria-label="Settings"
      className="flex gap-1 overflow-x-auto"
      onKeyDown={handleKeyDown}
    >
      {SETTINGS_TABS.map((tab) => (
        <button
          key={tab}
          id={tabId(tab)}
          type="button"
          role="tab"
          aria-selected={tab === active}
          aria-controls={panelId(tab)}
          // One stop in the Tab order; the arrows move within the list.
          tabIndex={tab === active ? 0 : -1}
          onClick={() => onSelect(tab)}
          className={cn(
            '-mb-px shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            tab === active
              ? 'border-primary text-foreground'
              : 'border-transparent text-muted-foreground hover:text-foreground',
          )}
        >
          {LABELS[tab]}
        </button>
      ))}
    </div>
  );
}

/** Hidden, not unmounted: a ChipInput's half-typed entry and the job sites' undo stack survive a switch. */
export function SettingsTabPanel({
  tab,
  active,
  children,
}: {
  tab: SettingsTab;
  active: SettingsTab;
  children: ReactNode;
}) {
  return (
    <div
      role="tabpanel"
      id={panelId(tab)}
      aria-labelledby={tabId(tab)}
      data-tab={tab}
      hidden={tab !== active}
      className="space-y-5"
    >
      {children}
    </div>
  );
}
