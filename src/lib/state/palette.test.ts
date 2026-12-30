import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandRegistry, type Command } from '../../shared/commands';
import { Palette } from './palette.svelte';
import { Recent } from './recent';
import type { Workspace } from './workspace.svelte';

const sent = vi.hoisted(() => [] as string[]);
vi.mock('../ipc', () => ({ noteCommand: (id: string) => void sent.push(id) }));

const events: string[] = [];
const command = (id: string, more: Partial<Command> = {}): Command => ({
  id,
  title: id,
  run: (source) => events.push(`${id} from ${source}`),
  ...more,
});
const workspace = { focus: () => events.push('focus') } as unknown as Workspace;
const ids = (commands: Command[]) => commands.map(({ id }) => id);

describe('Palette', () => {
  const registry = new CommandRegistry([
    command('file.open'),
    command('view.palette'),
    command('notice.retry', { isHidden: true }),
    command('line.sort'),
    command('file.save'),
  ]);
  registry.passing = [command('recent.1')];
  beforeEach(() => void (events.length = sent.length = 0));

  it('has everything that makes sense at any time, and what was used last comes first, then files', () => {
    const recent = new Recent({ files: [], commands: ['file.save', 'gone', 'line.sort'] });
    const choices = new Palette(workspace, recent).choices(registry);
    expect(ids(choices)).toEqual(['file.save', 'line.sort', 'recent.1', 'file.open']);
  });

  it('gives the text the focus first, and remembers commands but not files', () => {
    const recent = new Recent({ files: [], commands: ['file.save'] });
    const palette = new Palette(workspace, recent);
    palette.isOpen = true;
    palette.pick(registry.get('line.sort'), registry);
    palette.pick(registry.get('recent.1'), registry);
    expect(events).toEqual(['focus', 'line.sort from page', 'focus', 'recent.1 from page']);
    expect([palette.isOpen, recent.commands, sent]).toEqual([false, ['line.sort', 'file.save'], ['line.sort']]);
  });
});
