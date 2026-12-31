/** Turns the shortcuts that a user wrote down into keys for the commands. */
import { defaultKey, keyParts, keyText, type Command } from './commands';

const MODIFIERS: Record<string, string> = {
  ctrl: 'Ctrl',
  control: 'Ctrl',
  // The same file may be used on Windows, where the Cmd key of a Mac is Ctrl.
  cmd: 'Mod',
  command: 'Mod',
  mod: 'Mod',
  alt: 'Alt',
  option: 'Alt',
  shift: 'Shift',
};
const NAMES = [
  'Tab',
  'Enter',
  'Space',
  'Escape',
  'Backspace',
  'Delete',
  'Insert',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
];
const KEYS = new Map(NAMES.flatMap((name) => [[name.toLowerCase(), name], [name.toLowerCase().replace('arrow', ''), name]]));

/** Every way to write a shortcut leads to the same text here, so that two can be compared. */
function identity(key: string, mac: boolean): string {
  const parts = keyParts(key);
  const name = parts.pop() ?? '';
  const held = new Set(parts.map((part) => (part === 'Mod' ? (mac ? 'Cmd' : 'Ctrl') : part)));
  return [...[...held].sort(), name.toLowerCase()].join('-');
}

/**
 * Reads a shortcut such as `Ctrl+Shift+T` and returns it in CodeMirror's notation. Throws an error for
 * the user if it cannot be used.
 */
export function parseKey(written: string, mac: boolean): string {
  let rest = written.trim();
  const held = new Set<string>();
  // The key itself can be a plus or a minus.
  for (let match; (match = /^([a-z]+)\s*[+-]\s*(?=.)/i.exec(rest)); rest = rest.slice(match[0].length)) {
    const modifier = MODIFIERS[match[1]?.toLowerCase() ?? ''];
    if (!modifier) throw new Error(`"${match[1]}" is not a key to hold down. Use Ctrl, Cmd, Alt or Shift`);
    held.add(modifier === 'Ctrl' && !mac ? 'Mod' : modifier);
  }
  const isFunctionKey = /^f([1-9]|1\d|2[0-4])$/i.test(rest);
  const name = isFunctionKey ? rest.toUpperCase() : (KEYS.get(rest.toLowerCase()) ?? rest.toLowerCase());
  if (!isFunctionKey && !KEYS.has(rest.toLowerCase()) && [...rest].length !== 1) {
    throw new Error(`"${written}" is not a known key`);
  }
  if (!isFunctionKey && !['Ctrl', 'Mod', 'Alt'].some((modifier) => held.has(modifier))) {
    throw new Error(`"${written}" needs Ctrl, ${mac ? 'Cmd or Option' : 'or Alt'}, or it could not be typed any more`);
  }
  const key = [...['Ctrl', 'Mod', 'Alt', 'Shift'].filter((modifier) => held.has(modifier)), name].join('-');
  if (['Mod-c', 'Mod-x', 'Mod-v'].includes(key)) throw new Error(`${keyText(key, mac)} belongs to the clipboard`);
  return key;
}

export interface CustomKeys {
  /** The key of each command that has another one than usual. Empty for none. */
  keys: Map<string, string>;
  problems: { id: string; message: string }[];
}

/**
 * `wanted` has a shortcut for each command ID, or an empty text for none. What cannot be used is
 * reported and left out, so its command keeps the usual key.
 */
export function customKeys(commands: Command[], wanted: Record<string, string>, mac: boolean): CustomKeys {
  const keys = new Map<string, string>();
  const problems: CustomKeys['problems'] = [];
  for (const [id, written] of Object.entries(wanted)) {
    if (!commands.some((command) => command.id === id)) {
      problems.push({ id, message: `there is no command "${id}"` });
      continue;
    }
    try {
      keys.set(id, written.trim() && parseKey(written, mac));
    } catch (error) {
      problems.push({ id, message: (error as Error).message });
    }
  }

  // Leaving one out brings its usual key back, which another one may use. So this starts again after each.
  for (let clash; (clash = findClash(commands, keys, mac)); keys.delete(clash.id)) {
    const text = keyText(keys.get(clash.id) ?? '', mac);
    problems.push({ id: clash.id, message: `${text} is the shortcut of "${clash.other}" already` });
  }
  return { keys, problems };
}

/** The last shortcut of the user that is the same as the one of another command. */
function findClash(commands: Command[], keys: Map<string, string>, mac: boolean) {
  for (const [id, key] of [...keys].reverse()) {
    if (!key) continue;
    const other = commands.find((command) => {
      const used = keys.get(command.id) ?? defaultKey(command, mac);
      return command.id !== id && used && identity(used, mac) === identity(key, mac);
    });
    if (other) return { id, other: other.title };
  }
  return undefined;
}
