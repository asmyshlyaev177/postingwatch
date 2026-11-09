// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import {
  DASHBOARD_SOURCE,
  EXTENSION_SOURCE,
  type CheckOutcome,
  type PageMessage,
} from '@postingwatch/core/extension-bridge';

import type { Job } from '#src/api.js';

vi.mock('#src/api.js', () => ({ fetchJobs: vi.fn() }));

import { fetchJobs } from '#src/api.js';
import { CheckNewButton } from '#src/components/CheckNewButton.js';

const READ_KEY = 'postingwatch:read';
const LINKEDIN = 'www.linkedin.com';
const OTHER_BOARD = 'boards.greenhouse.io';
const PURPOSE =
  "Open and check new postings: LinkedIn tabs that don't match your work types close by themselves.";
const NEEDS_EXTENSION = `${PURPOSE} Needs the PostingWatch extension in this browser.`;
const REFUSED = `${PURPOSE} The extension's API URL is set to another address; set it to ${location.origin} in the extension's popup.`;

const job = (id: number, site = OTHER_BOARD): Job => ({
  id,
  status: 'passed',
  reason: null,
  site,
  url: `https://${site}/jobs/${id}`,
  urls: [`https://${site}/jobs/${id}`],
  title: `Job ${id}`,
  company: null,
  posted: null,
  locations: null,
  createdAt: 0,
  classifiedAt: 0,
  ghost: null,
});

/** A row the extension opens as a LinkedIn check: a LinkedIn posting among its addresses, whatever its site. */
const linkedInJob = (id: number, site = LINKEDIN): Job => {
  const row = job(id, site);
  return { ...row, urls: [...row.urls, `https://www.linkedin.com/jobs/view/${id}/`] };
};

/** What the page posted to the bridge, with the origin it addressed. */
let posted: { message: PageMessage; targetOrigin: string }[] = [];

beforeEach(() => {
  posted = [];
  localStorage.clear();
  vi.spyOn(window, 'postMessage').mockImplementation((message: unknown, targetOrigin?: unknown) => {
    posted.push({ message: message as PageMessage, targetOrigin: String(targetOrigin) });
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.mocked(fetchJobs).mockReset();
});

const checks = () =>
  posted.flatMap(({ message }) => (message.type === 'check-job' ? [message] : []));

/** Acts as the extension's bridge script: a message event on this window, from this origin. */
const fromBridge = (data: unknown, init: MessageEventInit = {}) =>
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', { data, origin: location.origin, source: window, ...init }),
    );
  });

const sayReady = () => fromBridge({ source: EXTENSION_SOURCE, type: 'ready' });

const answer = (index: number, result: CheckOutcome) =>
  fromBridge({
    source: EXTENSION_SOURCE,
    type: 'check-result',
    requestId: checks()[index].requestId,
    result,
  });

const answerFor = (jobId: number, result: CheckOutcome) =>
  answer(
    checks().findIndex((check) => check.jobId === jobId),
    result,
  );

const pages = (...pageItems: Job[][]) => {
  pageItems.forEach((items, i) => {
    const isLast = i === pageItems.length - 1;
    vi.mocked(fetchJobs).mockResolvedValueOnce({ items, next: isLast ? null : items.at(-1)!.id });
  });
};

const markRead = (...ids: number[]) => localStorage.setItem(READ_KEY, JSON.stringify(ids));
const readIds = (): number[] => JSON.parse(localStorage.getItem(READ_KEY) ?? '[]') as number[];

const show = (url = '/') =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <CheckNewButton />
    </MemoryRouter>,
  );

const checkNew = () => screen.getByRole('button', { name: 'Check New' });
const status = () => document.querySelector('[aria-live="polite"]')?.textContent ?? '';

/** Answers each check as it is posted, in order, from the `from`th on. */
const answerEach = async (outcomes: CheckOutcome[], from = 0) => {
  for (const [i, result] of outcomes.entries()) {
    await waitFor(() => expect(checks()).toHaveLength(from + i + 1));
    await answer(from + i, result);
  }
};

const OPENED: CheckOutcome = { outcome: 'opened' };

const isDisabled = (button: HTMLElement) => button.getAttribute('aria-disabled') === 'true';
// On the wrapper: the button takes no pointer events while disabled, so its own title never shows.
const reasonOf = (button: HTMLElement) => button.parentElement?.getAttribute('title') ?? null;

describe('Check New before the extension answers', () => {
  it('says only what it does while the first pings are out, then is enabled on ready', async () => {
    show();
    expect(isDisabled(checkNew())).toBe(true);
    expect(reasonOf(checkNew())).toBe(PURPOSE);
    expect(posted).toContainEqual({
      message: { source: DASHBOARD_SOURCE, type: 'ping' },
      targetOrigin: location.origin,
    });

    await sayReady();
    expect(isDisabled(checkNew())).toBe(false);
    expect(checkNew().getAttribute('title')).toBe(PURPOSE);
  });

  it('says it needs the extension once 5 s of pings go unanswered', async () => {
    vi.useFakeTimers();
    show();
    await act(() => vi.advanceTimersByTimeAsync(4_999));
    expect(reasonOf(checkNew())).toBe(PURPOSE);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(isDisabled(checkNew())).toBe(true);
    expect(reasonOf(checkNew())).toBe(NEEDS_EXTENSION);
    expect(checkNew().getAttribute('aria-description')).toBe(NEEDS_EXTENSION);
  });

  it("names this page's address when the extension refuses it", async () => {
    show();
    await fromBridge({ source: EXTENSION_SOURCE, type: 'refused' });
    expect(isDisabled(checkNew())).toBe(true);
    expect(reasonOf(checkNew())).toBe(REFUSED);
  });

  it('ignores a click while disabled, and can still be focused to hear why', async () => {
    show();
    await fromBridge({ source: EXTENSION_SOURCE, type: 'refused' });
    checkNew().focus();
    expect(document.activeElement).toBe(checkNew());
    fireEvent.click(checkNew());
    expect(fetchJobs).not.toHaveBeenCalled();
  });

  it('stays disabled on a ready from another origin', async () => {
    show();
    await fromBridge({ source: EXTENSION_SOURCE, type: 'ready' }, { origin: 'http://evil.test' });
    expect(isDisabled(checkNew())).toBe(true);
  });
});

describe('a Check New run', () => {
  it('checks only the unread Sent rows of the range, across pages, newest first', async () => {
    markRead(4, 1);
    pages([job(6), job(5), job(4)], [job(3), job(2), job(1)]);
    show('/?range=%27week%27');
    await sayReady();
    fireEvent.click(checkNew());

    await answerEach([OPENED, OPENED, OPENED, OPENED]);
    expect(checks().map((c) => c.jobId)).toEqual([6, 5, 3, 2]);
    expect(posted.every(({ targetOrigin }) => targetOrigin === location.origin)).toBe(true);
    expect(vi.mocked(fetchJobs).mock.calls.map(([params]) => params)).toEqual([
      { status: ['passed'], q: '', days: 7, limit: 200, before: undefined },
      { status: ['passed'], q: '', days: 7, limit: 200, before: 4 },
    ]);
    await waitFor(() => expect(status()).toBe('Checked 4'));
  });

  it('marks a row read once its tab opened, and names only the failures in the summary', async () => {
    vi.useFakeTimers();
    pages([job(6), job(5), job(4), job(3), job(2), job(1)]);
    show();
    await sayReady();
    fireEvent.click(checkNew());
    // Past the LinkedIn pause, so each answer's next check is out.
    const settle = () => act(() => vi.advanceTimersByTimeAsync(3_000));
    await settle();

    expect(checks()).toHaveLength(1);
    // Read only as checked, never up front.
    expect(readIds()).toEqual([]);
    expect(status()).toBe('Checking 1 of 6…');
    await answer(0, { outcome: 'closed' });
    expect(readIds()).toEqual([6]);
    const rest: CheckOutcome[] = [
      { outcome: 'kept' },
      { outcome: 'unread' },
      OPENED,
      // Nothing opened, so the reader has not seen it.
      { outcome: 'skipped' },
      { outcome: 'failed', error: 'no tab' },
    ];
    for (const [i, result] of rest.entries()) {
      await settle();
      await answer(i + 1, result);
    }
    await settle();

    expect(status()).toBe('Checked 6: 1 failed: no tab');
    expect(readIds().sort((a, b) => a - b)).toEqual([3, 4, 5, 6]);
  });

  it('says Nothing new and posts no check when every Sent row is read', async () => {
    markRead(2, 1);
    pages([job(2), job(1)]);
    show();
    await sayReady();
    fireEvent.click(checkNew());

    await waitFor(() => expect(status()).toBe('Nothing new'));
    expect(checks()).toEqual([]);
  });

  it('says why when the rows cannot be listed, and can run again', async () => {
    vi.mocked(fetchJobs).mockRejectedValueOnce(new Error('HTTP 500'));
    show();
    await sayReady();
    fireEvent.click(checkNew());

    await waitFor(() => expect(status()).toBe('Check New failed: HTTP 500'));
    expect(checks()).toEqual([]);
    expect(isDisabled(checkNew())).toBe(false);
  });

  it('ends after the current row once Stop is pressed', async () => {
    pages([job(3), job(2), job(1)]);
    show();
    await sayReady();
    fireEvent.click(checkNew());

    await waitFor(() => expect(checks()).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await answer(0, OPENED);

    await waitFor(() => expect(status()).toBe('Stopped after 1 of 3'));
    expect(checks()).toHaveLength(1);
    expect(readIds()).toEqual([3]);
    expect(checkNew()).toBeTruthy();
  });

  it('ignores a result from another origin, window or source, or for another request', async () => {
    pages([job(1)]);
    show();
    await sayReady();
    fireEvent.click(checkNew());
    await waitFor(() => expect(checks()).toHaveLength(1));
    const { requestId } = checks()[0];
    const result = { source: EXTENSION_SOURCE, type: 'check-result', requestId, result: OPENED };

    await fromBridge(result, { origin: 'http://evil.test' });
    await fromBridge(result, { source: null });
    await fromBridge({ ...result, source: 'someone-else' });
    await fromBridge({ ...result, requestId: `${requestId}-other` });
    expect(status()).toBe('Checking 1 of 1…');
    expect(readIds()).toEqual([]);

    await fromBridge(result);
    await waitFor(() => expect(status()).toBe('Checked 1'));
  });
});

describe('a Check New run in time', () => {
  const flush = () => act(() => vi.advanceTimersByTimeAsync(0));
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  // The pause is random: pinned at both ends of the draw, so either bound moving fails.
  it.each([
    { draw: 0, notBefore: 2_000, by: 2_000 },
    { draw: 0.999, notBefore: 2_990, by: 3_000 },
  ])(
    'pauses after a LinkedIn outcome ($notBefore ms at a draw of $draw), whatever the row says its site is',
    async ({ draw, notBefore, by }) => {
      vi.useFakeTimers();
      vi.spyOn(Math, 'random').mockReturnValue(draw);
      // The extension decides what a LinkedIn check is: the outcome, never the row's site.
      pages([job(4), job(3, LINKEDIN), job(2, LINKEDIN), job(1)]);
      show();
      await sayReady();
      fireEvent.click(checkNew());
      await flush();
      expect(checks().map((c) => c.jobId)).toEqual([4]);

      await answer(0, { outcome: 'kept' });
      await wait(notBefore - 1);
      expect(checks()).toHaveLength(1);
      await wait(by - notBefore + 1);
      expect(checks().map((c) => c.jobId)).toEqual([4, 3]);

      await answer(1, OPENED);
      await flush();
      expect(checks().map((c) => c.jobId)).toEqual([4, 3, 2]);
      await answer(2, { outcome: 'skipped' });
      await flush();
      expect(checks().map((c) => c.jobId)).toEqual([4, 3, 2, 1]);
    },
  );

  it("checks other boards' rows while a LinkedIn check and its pause run, and LinkedIn's one at a time", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    // Row 3 is another board's by its site and url, and a LinkedIn check by the address merged into it.
    pages([linkedInJob(5), job(4), linkedInJob(3, OTHER_BOARD), job(2), job(1)]);
    show();
    await sayReady();
    fireEvent.click(checkNew());
    await flush();
    const checkedIds = () =>
      checks()
        .map((c) => c.jobId)
        .sort((a, b) => b - a);
    expect(checkedIds()).toEqual([5, 4]);

    await answerFor(4, OPENED);
    await flush();
    expect(checkedIds()).toEqual([5, 4, 2]);
    await answerFor(2, OPENED);
    await flush();
    expect(checkedIds()).toEqual([5, 4, 2, 1]);
    await answerFor(1, OPENED);

    await answerFor(5, { outcome: 'kept' });
    await wait(1_999);
    expect(checkedIds()).toEqual([5, 4, 2, 1]);
    await wait(1);
    expect(checkedIds()).toEqual([5, 4, 3, 2, 1]);
    await answerFor(3, { outcome: 'closed' });
    await flush();
    expect(status()).toBe('Checked 5');
  });

  it('ends at once on 3 failures in a row across both lanes, cutting a LinkedIn pause short', async () => {
    vi.useFakeTimers();
    pages([linkedInJob(5), linkedInJob(4), job(3), job(2), job(1)]);
    show();
    await sayReady();
    fireEvent.click(checkNew());
    await flush();

    await answerFor(5, { outcome: 'kept' });
    for (const id of [3, 2, 1]) {
      await answerFor(id, { outcome: 'failed', error: `no tab for ${id}` });
      await flush();
    }
    expect(status()).toBe('Stopped after 4 of 5: 3 failed: no tab for 1');
    expect(checks().map((c) => c.jobId)).not.toContain(4);
  });

  // A gone extension fails both lanes, so the count runs across them in the order results arrive.
  const failFor = (id: number) => answerFor(id, { outcome: 'failed', error: `no tab for ${id}` });

  it('counts failures in a row across both lanes', async () => {
    vi.useFakeTimers();
    pages([linkedInJob(5), linkedInJob(4), job(3), job(2), job(1)]);
    show();
    await sayReady();
    fireEvent.click(checkNew());
    await flush();
    for (const id of [5, 3, 2]) {
      await failFor(id);
      await flush();
    }
    expect(checks().map((c) => c.jobId)).not.toContain(1);
    await answerFor(4, OPENED);
    await flush();
    expect(status()).toBe('Stopped after 4 of 5: 3 failed: no tab for 2');
  });

  it('resets the count on a success in either lane', async () => {
    vi.useFakeTimers();
    pages([linkedInJob(5), job(4), job(3), job(2), job(1)]);
    show();
    await sayReady();
    fireEvent.click(checkNew());
    await flush();
    for (const id of [4, 3]) {
      await failFor(id);
      await flush();
    }
    await answerFor(5, { outcome: 'kept' });
    await failFor(2);
    await flush();
    expect(checks().map((c) => c.jobId)).toContain(1);
  });

  it('fails a check the extension never answers after 60 s, and leaves the row unread', async () => {
    vi.useFakeTimers();
    pages([job(1)]);
    show();
    await sayReady();
    fireEvent.click(checkNew());
    await flush();
    expect(checks()).toHaveLength(1);

    await wait(59_999);
    expect(status()).toBe('Checking 1 of 1…');
    await wait(1);
    expect(status()).toBe('Checked 1: 1 failed: The extension did not answer in 60 s');
    expect(readIds()).toEqual([]);
  });
});

describe('a Check New run, clicked twice', () => {
  // The second click of a double-click lands where Check New was.
  it('shows a label where Check New was, so the second click cannot stop the run', async () => {
    pages([job(2), job(1)]);
    show();
    await sayReady();
    const wrapper = checkNew().parentElement!;
    fireEvent.click(checkNew());
    await waitFor(() => expect(checks()).toHaveLength(1));

    const inStartsPlace = wrapper.firstElementChild!;
    expect(inStartsPlace.textContent).toBe('Checking 1 of 2…');
    expect(inStartsPlace.closest('button')).toBeNull();
    fireEvent.click(inStartsPlace);
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();

    await answer(0, OPENED);
    await waitFor(() => expect(checks()).toHaveLength(2));
    await answer(1, OPENED);
    await waitFor(() => expect(status()).toBe('Checked 2'));
  });
});

describe('a Check New run over many rows', () => {
  const rows = (count: number) => Array.from({ length: count }, (_, i) => job(count - i));

  it('asks before opening more than 20 tabs, and opens them on Open', async () => {
    pages(rows(21));
    show();
    await sayReady();
    fireEvent.click(checkNew());

    await waitFor(() => expect(status()).toBe('Open 21 tabs?'));
    expect(checks()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    await waitFor(() => expect(checks().map((c) => c.jobId)).toEqual([21]));
  });

  it('goes back to idle on Cancel, marking nothing read', async () => {
    pages(rows(21));
    show();
    await sayReady();
    fireEvent.click(checkNew());

    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(checkNew()).toBeTruthy();
    expect(status()).toBe('');
    expect(checks()).toEqual([]);
    expect(readIds()).toEqual([]);
  });

  it('starts 20 rows at once', async () => {
    pages(rows(20));
    show();
    await sayReady();
    fireEvent.click(checkNew());

    await waitFor(() => expect(checks().map((c) => c.jobId)).toEqual([20]));
    expect(screen.queryByRole('button', { name: 'Open' })).toBeNull();
  });
});

describe('a Check New run and the read marks', () => {
  it('skips a row read meanwhile, in this tab or another, without asking the extension', async () => {
    pages([job(3), job(2), job(1)]);
    show();
    await sayReady();
    fireEvent.click(checkNew());
    await waitFor(() => expect(checks()).toHaveLength(1));

    // Another tab writes the mark straight to storage.
    markRead(2);
    await answer(0, OPENED);
    await waitFor(() => expect(checks()).toHaveLength(2));
    expect(checks().map((c) => c.jobId)).toEqual([3, 1]);
    await answer(1, OPENED);

    await waitFor(() => expect(status()).toBe('Checked 3'));
  });
});

describe('a Check New run that keeps failing', () => {
  const failed = (error: string): CheckOutcome => ({ outcome: 'failed', error });

  it('ends after 3 failures in a row, naming the last error; a success in between resets the count', async () => {
    pages([job(7), job(6), job(5), job(4), job(3), job(2), job(1)]);
    show();
    await sayReady();
    fireEvent.click(checkNew());

    await answerEach([
      failed('a'),
      failed('b'),
      OPENED,
      failed('c'),
      failed('d'),
      failed('Extension context invalidated'),
    ]);

    await waitFor(() =>
      expect(status()).toBe('Stopped after 6 of 7: 5 failed: Extension context invalidated'),
    );
    expect(checks()).toHaveLength(6);
  });
});
