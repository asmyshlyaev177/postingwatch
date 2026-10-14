import { describe, it, expect } from 'vitest';
import { SearchBrowserGate } from '#src/search-browser-gate.js';

/** A promise and the function that settles it, for driving the gate step by step. */
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('SearchBrowserGate', () => {
  it('lets several pages share the browser at once', async () => {
    const gate = new SearchBrowserGate();
    await gate.enter();
    await expect(
      Promise.race([gate.enter().then(() => 'in'), tick().then(() => 'held')]),
    ).resolves.toBe('in');
  });

  // The relaunch kills every tab, so a LinkedIn read in progress finishes first.
  it('holds a rotation until the other pages have left', async () => {
    const gate = new SearchBrowserGate();
    await gate.enter(); // the sweep that rotates
    await gate.enter(); // a page still reading
    const order: string[] = [];

    const rotated = gate.rotate(async () => {
      order.push('switch');
      return true;
    });
    await tick();
    expect(order).toEqual([]);

    order.push('reader leaves');
    gate.leave();
    await expect(rotated).resolves.toBe(true);
    expect(order).toEqual(['reader leaves', 'switch']);
  });

  it('holds a page arriving mid-rotation until the new profile is up', async () => {
    const gate = new SearchBrowserGate();
    await gate.enter();
    const switching = deferred<boolean>();
    const order: string[] = [];

    const rotated = gate.rotate(() => switching.promise);
    const arriving = gate.enter().then(() => order.push('page enters'));
    await tick();
    expect(order).toEqual([]);

    order.push('relaunched');
    switching.resolve(true);
    await rotated;
    await arriving;
    expect(order).toEqual(['relaunched', 'page enters']);
  });

  // Two sweeps reaching their quota together would each wait for the other to leave.
  it('switches once for two rotations asked together, and both reconnect', async () => {
    const gate = new SearchBrowserGate();
    await gate.enter();
    await gate.enter();
    let switches = 0;
    const swap = async () => {
      switches++;
      return true;
    };

    await expect(Promise.all([gate.rotate(swap), gate.rotate(swap)])).resolves.toEqual([
      true,
      true,
    ]);
    expect(switches).toBe(1);
  });

  it('gives the rotating page its place back, so a later rotation still waits for it', async () => {
    const gate = new SearchBrowserGate();
    await gate.enter(); // A, rotates
    await gate.rotate(async () => true);
    await gate.enter(); // B
    let switched = false;

    const rotated = gate.rotate(async () => (switched = true)); // B rotates while A reads
    await tick();
    expect(switched).toBe(false);

    gate.leave(); // A
    await rotated;
    expect(switched).toBe(true);
  });

  it('lets pages in again after a switch that failed', async () => {
    const gate = new SearchBrowserGate();
    await gate.enter();
    await expect(
      gate.rotate(async () => {
        throw new Error('launch failed');
      }),
    ).rejects.toThrow('launch failed');
    await expect(
      Promise.race([gate.enter().then(() => 'in'), tick().then(() => 'held')]),
    ).resolves.toBe('in');
  });
});
