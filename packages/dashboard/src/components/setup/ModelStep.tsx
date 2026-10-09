import { useId, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { DEFAULT_PAID_MODEL, TESTED_MODELS } from '@jobbot/core/tested-models';
import { saveSettings, testModel } from '../../api';
import type { Health, ModelTestRequest, ModelTestResult } from '../../api';
import { Field } from '../settings-fields';
import { Button } from '../ui/button';
import { Input } from '../ui/input';

const HINTS = [
  { href: 'https://openrouter.ai/keys', text: 'Create a key at openrouter.ai/keys' },
  {
    href: 'https://openrouter.ai/settings/credits',
    text: 'Add a few dollars of credit; a posting costs a fraction of a cent',
  },
  {
    href: 'https://openrouter.ai/models',
    text: 'Any model OpenRouter lists works; the tested ones are suggested',
  },
];

/** Why the test failed, in the provider's words, or how long a passing one took. */
function TestOutcome({ result, error }: { result?: ModelTestResult; error: Error | null }) {
  const failure = error?.message ?? (result && !result.ok ? (result.error ?? 'failed') : null);
  if (failure) {
    return (
      <p className="break-all text-[11px] text-destructive">
        {failure} Check the key and the model, then test again.
      </p>
    );
  }
  if (!result) return null;
  return (
    <p className="text-[11px] text-muted-foreground">
      The model answered in {(result.ms / 1000).toFixed(1)} s.
    </p>
  );
}

/** The key and the model, saved only once a test request came back answered. */
export function ModelStep({ onDone, onSkip }: { onDone: () => void; onSkip: () => void }) {
  const queryClient = useQueryClient();
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState<string>(DEFAULT_PAID_MODEL);
  const modelsId = useId();

  const check = useMutation({ mutationFn: (request: ModelTestRequest) => testModel(request) });
  const save = useMutation({
    mutationFn: () =>
      saveSettings({ openrouterApiKey: apiKey.trim(), openrouterPaidModel: model.trim() }),
    onSuccess: (saved) => {
      queryClient.setQueryData(['settings'], saved);
      // The redirect reads health, and a refetch may still be out: the saved key is the proof.
      queryClient.setQueryData<Health>(['health'], (h) => h && { ...h, needsSetup: false });
      void queryClient.invalidateQueries({ queryKey: ['health'] });
      onDone();
    },
  });

  const filled = apiKey.trim().length > 0 && model.trim().length > 0;
  // An edit after a pass is untested: the gate is on what was checked, not on having checked once.
  const passed = check.data?.ok === true && !check.isPending;

  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">
        Every posting is read by a model through OpenRouter. The key stays in settings.jsonc on this
        machine.
      </p>
      <Field label="OpenRouter API key">
        <Input
          type="password"
          autoComplete="off"
          placeholder="sk-or-v1-…"
          value={apiKey}
          onChange={(e) => {
            check.reset();
            setApiKey(e.target.value);
          }}
        />
      </Field>
      <Field label="Model" hint="Tested on the classifier, best first.">
        <Input
          list={modelsId}
          spellCheck={false}
          value={model}
          onChange={(e) => {
            check.reset();
            setModel(e.target.value);
          }}
        />
        <datalist id={modelsId}>
          {TESTED_MODELS.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      </Field>
      <ul className="space-y-1 text-[11px] text-muted-foreground">
        {HINTS.map((hint) => (
          <li key={hint.href}>
            <a
              href={hint.href}
              target="_blank"
              rel="noreferrer"
              className="text-primary hover:underline"
            >
              {hint.text}
            </a>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={!filled || check.isPending}
          onClick={() => check.mutate({ model: model.trim(), apiKey: apiKey.trim() })}
        >
          {check.isPending ? 'Testing…' : 'Test connection'}
        </Button>
        <Button type="button" disabled={!passed || save.isPending} onClick={() => save.mutate()}>
          {save.isPending ? 'Saving…' : 'Continue'}
        </Button>
        <button
          type="button"
          className="ml-auto text-xs text-muted-foreground hover:text-foreground"
          onClick={onSkip}
        >
          Skip setup
        </button>
      </div>
      <TestOutcome result={check.data} error={check.error} />
      {save.error && <p className="text-[11px] text-destructive">{save.error.message}</p>}
    </div>
  );
}
