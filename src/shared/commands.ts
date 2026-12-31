/**
 * One list of everything a user can do. Shortcuts, the native menu and lists in the window all start
 * commands from here, so they cannot drift apart.
 *
 * The page handles every shortcut and the menu only shows them: see docs/decisions/0004-shortcuts.md.
 */
import type { Extension } from '@codemirror/state';
import { keymap, runScopeHandlers, ViewPlugin, type KeyBinding } from '@codemirror/view';

export const isMac = navigator.userAgent.includes('Mac');

/** Where a command was started. Only the tests look at it. */
export type Source = 'page' | 'menu';

export interface Command {
  /** Parts are separated by dots, and the parts before the last one name its group. */
  id: string;
  /** Makes sense on its own, as in a command palette. */
  title: string;
  /** A shorter title for a menu or list that already says the rest. */
  label?: string;
  /** In CodeMirror's notation, where `Mod` is Cmd on a Mac and Ctrl elsewhere. */
  key?: string;
  /** Replaces `key` on a Mac. Empty for no shortcut there. */
  mac?: string;
  run: (source: Source) => void;
}

export type MenuEntry =
  | { kind: 'command'; id: string; title: string; shortcut?: string }
  /** Something the system does itself, under its usual name unless there is a `title`. */
  | { kind: 'native'; item: NativeItem; title?: string }
  | { kind: 'separator' }
  /** `&` marks the letter that opens it with Alt on Windows. `role` tells macOS what the menu is. */
  | { kind: 'submenu'; title: string; items: MenuEntry[]; role?: 'window' | 'help' };

/** Mirrors NativeItem in src-tauri/src/shared/menu.rs. */
export type NativeItem =
  | 'about'
  | 'bringAllToFront'
  | 'copy'
  | 'cut'
  | 'fullscreen'
  | 'hide'
  | 'hideOthers'
  | 'minimize'
  | 'paste'
  | 'services'
  | 'showAll'
  | 'zoom';

export class CommandRegistry {
  readonly #commands = new Map<string, Command>();
  readonly #mac: boolean;

  constructor(commands: Command[], mac = isMac) {
    this.#mac = mac;
    const keys = new Set<string>();
    for (const command of commands) {
      if (this.#commands.has(command.id)) throw new Error(`Two commands are called ${command.id}`);
      this.#commands.set(command.id, command);
      const key = this.keyOf(command);
      if (key && keys.has(key)) throw new Error(`Two commands use ${key}`);
      if (key) keys.add(key);
    }
  }

  get(id: string): Command {
    const command = this.#commands.get(id);
    if (!command) throw new Error(`No command is called ${id}`);
    return command;
  }

  all(): Command[] {
    return [...this.#commands.values()];
  }

  /** The commands whose ID starts with `name` and a dot. */
  group(name: string): Command[] {
    return this.all().filter((command) => command.id.startsWith(`${name}.`));
  }

  run(id: string, source: Source): void {
    this.get(id).run(source);
  }

  keyOf({ key, mac }: Command): string | undefined {
    return this.#mac ? (mac ?? key) : key;
  }

  /** The title and the shortcut, for a tooltip. */
  hint(id: string): string {
    const command = this.get(id);
    const key = this.keyOf(command);
    return key ? `${command.title} (${keyText(key, this.#mac)})` : command.title;
  }

  menuEntry(id: string): MenuEntry {
    const command = this.get(id);
    const key = this.keyOf(command);
    const shortcut = key && accelerator(key);
    return { kind: 'command', id, title: command.label ?? command.title, ...(shortcut && { shortcut }) };
  }
}

/** From CodeMirror's notation to the one for native menus: `Mod-Shift-s` becomes `CmdOrCtrl+Shift+S`. */
export function accelerator(key: string): string {
  return key
    .split('-')
    .map((part) => (part === 'Mod' ? 'CmdOrCtrl' : part.length === 1 ? part.toUpperCase() : part))
    .join('+');
}

/** Macs show symbols in this order and without anything between them. */
const MAC_SYMBOLS = { Ctrl: '\u2303', Alt: '\u2325', Shift: '\u21e7', Mod: '\u2318' };

/** How the system writes a shortcut. */
export function keyText(key: string, mac: boolean): string {
  const parts = key.split('-').map((part) => (part.length === 1 ? part.toUpperCase() : part));
  if (!mac) return parts.map((part) => (part === 'Mod' ? 'Ctrl' : part)).join('+');
  const held = Object.entries(MAC_SYMBOLS).flatMap(([name, symbol]) => (parts.includes(name) ? symbol : []));
  return held.join('') + (parts.at(-1) ?? '');
}

/** Makes the shortcuts work everywhere in the window, also when something else than the editor has focus. */
export function shortcuts(registry: CommandRegistry): Extension {
  const bindings: KeyBinding[] = [];
  for (const command of registry.all()) {
    const key = registry.keyOf(command);
    if (!key) continue;
    // Returning true claims the key. Without that, macOS would also run it from the menu.
    const run = () => (registry.run(command.id, 'page'), true);
    bindings.push({ key, run, scope: 'editor window' });
  }
  const outsideEditor = ViewPlugin.define((view) => {
    const listener = (event: KeyboardEvent) => {
      // The editor has already prevented the default of keys that it handled.
      if (!event.defaultPrevented && runScopeHandlers(view, event, 'window')) event.preventDefault();
    };
    window.addEventListener('keydown', listener);
    return { destroy: () => window.removeEventListener('keydown', listener) };
  });
  return [keymap.of(bindings), outsideEditor];
}
