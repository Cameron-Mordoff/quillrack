import type { Command, CommandRegistry } from '../../shared/commands';
import type { Recent } from './recent';
import type { Workspace } from './workspace.svelte';

/** The list in which every command can be found by its name. */
export class Palette {
  isOpen = $state(false);
  readonly #workspace: Workspace;
  readonly #recent: Recent;
  /** What had the focus before. */
  #before: Element | null = null;

  constructor(workspace: Workspace, recent: Recent) {
    this.#workspace = workspace;
    this.#recent = recent;
  }

  toggle(): void {
    if (this.isOpen) return this.close();
    this.#before = document.activeElement;
    this.isOpen = true;
  }

  /** Leads back to where the user was. */
  close(): void {
    this.isOpen = false;
    const before = this.#before;
    if (before instanceof HTMLElement && before !== document.body && before.isConnected) before.focus();
    else this.#workspace.focus();
  }

  /** Everything that makes sense at any time. What was picked last comes first, and then the recent files. */
  choices(commands: CommandRegistry): Command[] {
    const all = [...commands.passing, ...commands.all()].filter(({ id, isHidden }) => !isHidden && id !== 'view.palette');
    const { commands: used } = this.#recent;
    const rank = ({ id }: Command) => (used.includes(id) ? used.indexOf(id) : used.length);
    return all.sort((a, b) => rank(a) - rank(b));
  }

  pick(command: Command, commands: CommandRegistry): void {
    this.isOpen = false;
    // Commands for the text do nothing while a field has the focus.
    this.#workspace.focus();
    // A recent file is only there for a while, so it does not count as a command that was used.
    if (!commands.passing.includes(command)) this.#recent.note(command.id);
    command.run('page');
  }
}
