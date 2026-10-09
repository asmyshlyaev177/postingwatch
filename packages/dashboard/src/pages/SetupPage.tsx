import { useNavigate, useSearchParams } from 'react-router';
import { ModelStep } from '../components/setup/ModelStep';
import { SearchStep } from '../components/setup/SearchStep';
import { markSetupSkipped } from '../lib/setup-skipped';
import { JOBS_PATH, SETUP_STEPS, setupPath, setupStepOf, type SetupStep } from '../routes';

const TITLES: Record<SetupStep, string> = {
  model: 'The model that reads every posting',
  search: 'What you are looking for',
};

/** The first-run wizard; Settings links its second step for a search started over. */
export function SetupPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  // The step is the URL, so a reload lands on the step in progress rather than on an empty key field.
  const step = setupStepOf(searchParams.get('step'));
  const number = SETUP_STEPS.indexOf(step) + 1;

  const toJobs = () => void navigate(JOBS_PATH, { replace: true });
  const skip = () => {
    markSetupSkipped();
    toJobs();
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
      <main className="mx-auto w-full max-w-2xl space-y-5 px-4 py-8 sm:px-6">
        <header className="space-y-1">
          <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
            Setup · step {number} of {SETUP_STEPS.length}
          </p>
          <h1 className="text-base font-semibold text-foreground">{TITLES[step]}</h1>
        </header>
        {step === 'model' && (
          <ModelStep
            onDone={() => void navigate(setupPath('search'), { replace: true })}
            onSkip={skip}
          />
        )}
        {step === 'search' && <SearchStep onDone={toJobs} />}
      </main>
    </div>
  );
}
