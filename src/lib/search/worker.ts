/** Holds a copy of the text and searches it. `Searcher` ends the whole worker if that takes too long. */
import {
  applyChanges,
  findAll,
  PatternError,
  replaceAll,
  replaceOne,
  TooSlowError,
  type Change,
  type Query,
  type Scope,
} from './engine';

export type Task =
  | { kind: 'find'; query: Query; scope: Scope; limit: number }
  | { kind: 'replaceAll'; query: Query; replacement: string; scope: Scope; limit: number }
  | { kind: 'replaceOne'; query: Query; replacement: string; scope: Scope; target: Scope };

export type Request =
  /** The first part takes the place of the old text. */
  | { kind: 'text'; part: string; isFirst: boolean }
  | { kind: 'changes'; changes: Change[] }
  | { kind: 'task'; id: number; task: Task };

export type Reply = { id: number; value: unknown } | { id: number; problem: string } | { id: number; isTooSlow: true };

let text = '';

function run(task: Task): { value: unknown; transfer: Transferable[] } {
  switch (task.kind) {
    case 'find': {
      const value = findAll(text, task.query, task.scope, task.limit);
      return { value, transfer: [value.positions.buffer] };
    }
    case 'replaceAll': {
      const value = replaceAll(text, task.query, task.replacement, task.scope, task.limit);
      const { positions, lengths } = value;
      return { value, transfer: lengths ? [positions.buffer, lengths.buffer] : [positions.buffer] };
    }
    case 'replaceOne':
      return { value: replaceOne(text, task.query, task.replacement, task.scope, task.target), transfer: [] };
  }
}

self.onmessage = ({ data }: MessageEvent<Request>) => {
  if (data.kind === 'text') text = data.isFirst ? data.part : text + data.part;
  else if (data.kind === 'changes') text = applyChanges(text, data.changes);
  else {
    const { id, task } = data;
    try {
      const { value, transfer } = run(task);
      self.postMessage({ id, value } satisfies Reply, { transfer });
    } catch (error) {
      if (error instanceof TooSlowError) return self.postMessage({ id, isTooSlow: true } satisfies Reply);
      const problem = error instanceof PatternError ? error.message : `The search failed. ${String(error)}`;
      self.postMessage({ id, problem } satisfies Reply);
    }
  }
};
