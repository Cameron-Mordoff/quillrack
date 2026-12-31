import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocumentInfo, OnDisk } from '../ipc';
import { DiskWatch, type WatchedTab } from './disk-watch';

const newTab = (id: number, folder: string | null = '/'): WatchedTab => ({
  file: { id, folder } as DocumentInfo,
  isWaiting: false,
  loading: undefined,
});
const missing = (id: number): OnDisk => ({ id, state: 'missing', hasFolder: true });

let tabs: WatchedTab[];
let busy: boolean;
/** The IDs of each request, and how to answer it. */
let requests: { ids: number[]; answer: (found: OnDisk[]) => Promise<void> }[];
let found: [number, string | undefined][];
let watch: DiskWatch<WatchedTab>;

const asked = () => requests.splice(0).map(({ ids }) => ids);

beforeEach(() => {
  vi.useFakeTimers();
  [tabs, busy, requests, found] = [[newTab(1), newTab(2), newTab(3)], false, [], []];
  const ask = (ids: number[]) =>
    new Promise<OnDisk[]>((resolve) => {
      const answer = async (result: OnDisk[]) => {
        resolve(result);
        await vi.advanceTimersByTimeAsync(0);
      };
      requests.push({ ids, answer });
    });
  watch = new DiskWatch(
    () => ({ active: tabs[0]!, tabs }),
    () => busy,
    ({ file }, onDisk) => found.push([file.id, onDisk?.state]),
    ask,
  );
});

describe('watching open files', () => {
  it('reports every file that it checked', async () => {
    watch.poll();
    const [active, others] = requests;
    expect([active?.ids, others?.ids]).toEqual([[1], [2, 3]]);
    await others?.answer([missing(3)]);
    await active?.answer([]);
    expect(found).toEqual([[2, undefined], [3, 'missing'], [1, undefined]]);
  });

  it('goes on with the visible tab while a share does not answer', async () => {
    watch.poll();
    await requests[0]?.answer([]);
    requests = [];
    watch.poll();
    expect(asked()).toEqual([[1]]);
    // Not asked again before there is an answer, but another tab is.
    watch.poll();
    expect(asked()).toEqual([]);
    watch.look(tabs[1]!);
    expect(asked()).toEqual([[2]]);
  });

  it('leaves out tabs without a file and those that load', () => {
    tabs = [newTab(1, null), { ...newTab(2), isWaiting: true }, { ...newTab(3), loading: Promise.resolve() }, newTab(4)];
    watch.poll();
    expect(asked()).toEqual([[4]]);
  });

  it('ignores answers that come during a save', async () => {
    watch.poll();
    busy = true;
    await requests[0]?.answer([missing(1)]);
    expect(found).toEqual([]);
    requests = [];
    watch.poll();
    expect(asked()).toEqual([]);
    // The save itself wants to know.
    const checking = watch.check(tabs[0]!);
    await requests[0]?.answer([missing(1)]);
    await checking;
    expect(found).toEqual([[1, 'missing']]);
  });

  it('lets a file rest that takes long to reload', async () => {
    watch.rest(tabs[0]!, 500);
    await vi.advanceTimersByTimeAsync(4900);
    watch.poll();
    expect(asked()).toEqual([[2, 3]]);
    await vi.advanceTimersByTimeAsync(200);
    watch.look(tabs[0]!);
    expect(asked()).toEqual([[1]]);
  });
});
