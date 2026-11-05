import { Navigate, Route, Routes, useMatch } from 'react-router';
import { ModelDownDialog } from './components/ModelDownDialog';
import { useHealth } from './hooks/useJobs';
import { isSetupSkipped } from './lib/setup-skipped';
import { JobPage } from './pages/JobPage';
import { JobsPage } from './pages/JobsPage';
import { BrowserStartPage } from './pages/BrowserStartPage';
import { SettingsPage } from './pages/SettingsPage';
import { SetupPage } from './pages/SetupPage';
import { BROWSER_START_PATH, JOB_PATH, jobIdOf, SETTINGS_PATH, SETUP_PATH } from './routes';

export default function App() {
  const jobId = jobIdOf(useMatch(JOB_PATH)?.params.id);
  const onSetup = useMatch(SETUP_PATH) !== null;
  // A tab of its own that leaves for the container's view; the wizard waits for the dashboard's tab.
  const onBrowserStart = useMatch(BROWSER_START_PATH) !== null;
  // A fresh install has no model key: the wizard, until it is saved or declined in this browser.
  const toSetup =
    useHealth()?.needsSetup === true && !onSetup && !onBrowserStart && !isSetupSkipped();
  return (
    <div className="relative flex h-screen flex-col overflow-hidden bg-background text-sm">
      {toSetup ? (
        <Navigate to={SETUP_PATH} replace />
      ) : (
        <Routes>
          <Route path={SETUP_PATH} element={<SetupPage />} />
          <Route path={SETTINGS_PATH} element={<SettingsPage />} />
          <Route path={BROWSER_START_PATH} element={<BrowserStartPage />} />
          {/* Anything else is the list: the API serves index.html for every
            non-/api path, so an unknown one would otherwise render nothing. */}
          <Route
            path="*"
            element={
              <div inert={jobId !== null} className="flex min-h-0 flex-1 flex-col">
                <JobsPage />
              </div>
            }
          />
        </Routes>
      )}
      {/* A job's page covers the list rather than replacing it, so going back finds the
          list as it was left: scrolled, paged, and still patched by the stream. */}
      {jobId !== null && <JobPage key={jobId} id={jobId} />}
      {/* Here and not in the list, which is inert under a job's page, dialog included. Not on the
          browser start page: that tab only waits for the container and then leaves. */}
      {!onBrowserStart && <ModelDownDialog />}
    </div>
  );
}
