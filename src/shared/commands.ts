/**
 * One list of everything a user can do. Shortcuts, the native menu and lists in the window all start
 * commands from here, so they cannot drift apart.
 *
 * The page handles every shortcut and the menu only shows them: see docs/decisions/0004-shortcuts.md.
 */
import type { Extension } from '@codemirror/state';
import { keymap, runScopeHandlers, ViewPlugin, type KeyBinding } from '@codemirror/view';
import { createSubscriber } from 'svelte/reactivity';

export const isMac = navigator.userAgent.includes('Mac');

/** Where a command was started. */
export type Source = 'page' | 'menu';

export interface Command {
  /** Parts are separated by dots, and the parts before the last one name its group. */
  id: string;
  /** Makes sense on its own, as in a command palette. */
  title: string;
  /** A shorter title for a menu or list that already says the rest. */
  label?: string;
  /** Says more in a command palette, such as the folder of a file. */
  detail?: string;
  /** In CodeMirror's notation, where `Mod` is Cmd on a Mac and Ctrl elsewhere. */
  key?: string;
  /** Replaces `key` on a Mac. Empty for no shortcut there. */
  mac?: string;
  /** Does the same, but is not shown anywhere. It goes away if the user picks another shortcut. */
  alsoKey?: string;
  /** For something that is on or off. The menu shows a check mark. */
  isOn?: () => boolean;
  /** It makes sense only at certain moments, so neither the menu nor the palette has it. */
  isHidden?: true;
  run: (source: Source) => void;
}

export type MenuEntry =
  | { kind: 'command'; id: string; title: string; shortcut?: string; checked?: boolean }
  /** Something the system does itself, under its usual name unless there is a `title`. */
  | { kind: 'native'; item: NativeItem; title?: string }
  | { kind: 'separator' }
  /**
   * `&` marks the letter that opens it with Alt on Windows. `role` tells macOS what the menu is. One with
   * an `id` can get other items later.
   */
  | { kind: 'submenu'; title: string; items: MenuEntry[]; role?: 'window' | 'help'; id?: string };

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

/** The shortcut that a command has unless the user changed it. */
export const defaultKey = ({ key, mac }: Command, isMac: boolean) => (isMac ? (mac ?? key) : key) || undefined;

export class CommandRegistry {
  readonly #commands = new Map<string, Command>();
  /** Commands that come and go, such as one for each recent file. They have no shortcuts. */
  passing: readonly Command[] = [];
  readonly #mac: boolean;
  #customKeys: ReadonlyMap<string, string> = new Map();
  #keysChanged = () => {};
  /** Whoever shows a shortcut hears when it changes. */
  readonly #watchKeys = createSubscriber((update) => {
    this.#keysChanged = update;
    return () => (this.#keysChanged = () => {});
  });

  constructor(commands: Command[], mac = isMac) {
    this.#mac = mac;
    const keys = new Set<string>();
    for (const command of commands) {
      if (this.#commands.has(command.id)) throw new Error(`Two commands are called ${command.id}`);
      this.#commands.set(command.id, command);
      for (const key of this.keysOf(command)) {
        if (keys.has(key)) throw new Error(`Two commands use ${key}`);
        keys.add(key);
      }
    }
  }

  find(id: string): Command | undefined {
    return this.#commands.get(id) ?? this.passing.find((command) => command.id === id);
  }

  get(id: string): Command {
    const command = this.find(id);
    if (!command) throw new Error(`No command is called ${id}`);
    return command;
  }

  /** Those that are always there. */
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

  keyOf(command: Command): string | undefined {
    this.#watchKeys();
    const custom = this.#customKeys.get(command.id);
    return custom === undefined ? defaultKey(command, this.#mac) : custom || undefined;
  }

  /** The one from `keyOf` comes first. */
  keysOf(command: Command): string[] {
    const also = this.#customKeys.has(command.id) ? undefined : command.alsoKey;
    return [this.keyOf(command), also].filter((key) => key !== undefined);
  }

  /**
   * Replaces the shortcuts of these commands, by ID. An empty one takes it away. `shortcuts` and the menu
   * have to be made again after this.
   */
  setKeys(keys: ReadonlyMap<string, string>): void {
    this.#customKeys = keys;
    this.#keysChanged();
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
    const checked = command.isOn?.();
    const title = command.label ?? command.title;
    return { kind: 'command', id, title, ...(shortcut && { shortcut }), ...(checked !== undefined && { checked }) };
  }
}

/** What to hold down, and then the key itself, which can be a minus. */
export const keyParts = (key: string) => key.split(/-(?!$)/);

/** From CodeMirror's notation to the one for native menus: `Mod-Shift-s` becomes `CmdOrCtrl+Shift+S`. */
export function accelerator(key: string): string {
  return keyParts(key)
    .map((part) => (part === 'Mod' ? 'CmdOrCtrl' : part.length === 1 ? part.toUpperCase() : part))
    .join('+');
}

/** For a title that is not ours. A menu would take `&` for the mark of a letter, and a tab for a shortcut. */
export const menuText = (text: string) => text.replaceAll('&', '&&').replace(/\p{Cc}/gu, ' ');

/** Macs show symbols in this order and without anything between them. */
const MAC_SYMBOLS = { Ctrl: '\u2303', Alt: '\u2325', Shift: '\u21e7', Mod: '\u2318' };

/** How the system writes a shortcut. */
export function keyText(key: string, mac: boolean): string {
  const parts = keyParts(key).map((part) => (part.length === 1 ? part.toUpperCase() : part));
  if (!mac) return parts.map((part) => (part === 'Mod' ? 'Ctrl' : part)).join('+');
  const held = Object.entries(MAC_SYMBOLS).flatMap(([name, symbol]) => (parts.includes(name) ? symbol : []));
  return held.join('') + (parts.at(-1) ?? '');
}

/** Makes the shortcuts work everywhere in the window, also when something else than the editor has focus. */
export function shortcuts(registry: CommandRegistry): Extension {
  const bindings: KeyBinding[] = [];
  const others: KeyBinding[] = [];
  for (const command of registry.all()) {
    // Returning true claims the key. Without that, macOS would also run it from the menu.
    const run = () => (registry.run(command.id, 'page'), true);
    registry.keysOf(command).forEach((key, index) => {
      (index ? others : bindings).push({ key, run, scope: 'editor window' });
    });
  }
  const outsideEditor = ViewPlugin.define((view) => {
    const listener = (event: KeyboardEvent) => {
      // The editor has already prevented the default of keys that it handled.
      if (!event.defaultPrevented && runScopeHandlers(view, event, 'window')) event.preventDefault();
    };
    window.addEventListener('keydown', listener);
    return { destroy: () => window.removeEventListener('keydown', listener) };
  });
  // The user may have given one of the others to another command, and the first one counts.
  return [keymap.of([...bindings, ...others]), outsideEditor];
}
