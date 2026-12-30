/**
 * The settings, as they are in settings.json. The user can edit that file at any time, so it is read
 * again and again, and the settings screen changes only what it has to. Rust owns the file:
 * src-tauri/src/shared/settings_file.rs.
 */
import { isMac, type CommandRegistry } from '../../shared/commands';
import { customKeys } from '../../shared/custom-keys';
import { withMember } from '../../shared/json-text';
import { errorCode, readSettings, saveSettings, type NewFile, type SettingsText } from '../ipc';
import { DEFAULTS, encodingNamed, NEW_FILE, readValues, type Problem, type Values } from './values';

/** What it uses of Rust. The tests have their own. */
export interface Store {
  read: () => Promise<SettingsText>;
  save: (text: string, before: string | null) => Promise<void>;
}

/** `before` is what was used until now. */
export type Changed = (now: Values, before: Values) => void;

export class Settings {
  values = $state.raw<Values>(DEFAULTS);
  problems = $state.raw<Problem[]>([]);
  /** The file cannot be read, so it cannot be changed from here either. */
  isBroken = $state(false);
  /** Whether the settings screen is there. */
  isOpen = $state(false);

  readonly #store: Store;
  #commands: CommandRegistry | undefined;
  #changed: Changed = () => {};
  /** Null if there is no file. */
  #text: string | null | undefined;
  #mistake: string | undefined;
  #shortcutLines = new Map<string, number>();
  #last: Promise<unknown> = Promise.resolve();
  /** A check that has not started yet. */
  #planned: Promise<void> | undefined;

  constructor(store: Store = { read: readSettings, save: saveSettings }) {
    this.#store = store;
  }

  /** `changed` hears about everything from now on. The shortcuts have to wait for the commands until this. */
  connect(commands: CommandRegistry, changed: Changed): void {
    this.#commands = commands;
    this.#use(this.values, this.problems);
    this.#changed = changed;
  }

  /** Reads the file again. Never fails. If the disk is slow, checks do not pile up. */
  readonly check = () =>
    (this.#planned ??= this.#inTurn(() => {
      this.#planned = undefined;
      return this.#read();
    }));

  /** Writes one setting to the file. Fails with an error for `errorMessage`. */
  readonly change = <Key extends keyof Values>(key: Key, value: Values[Key]) =>
    this.#inTurn(async () => {
      for (let attempt = 1; !this.isBroken; attempt++) {
        const before = this.#text ?? null;
        const text = withMember(before ?? NEW_FILE, key, value);
        if (text === before) return;
        try {
          await this.#store.save(text, before);
          return this.#take({ text, mistake: null });
        } catch (error) {
          // Someone else was quicker, so this change goes on top of that one.
          if (errorCode(error) !== 'settingsChanged' || attempt === 3) throw error;
          await this.#read();
        }
      }
    });

  /** So that there is something to edit. */
  readonly createFile = () =>
    this.#inTurn(async () => {
      await this.#read();
      if (this.#text !== null) return;
      await this.#store.save(NEW_FILE, null).catch((error: unknown) => {
        if (errorCode(error) !== 'settingsChanged') throw error;
      });
      await this.#read();
    });

  /** What a new file is like. */
  get newFile(): NewFile {
    const { newFileEncoding, newFileLineEnding } = this.values;
    const { name, bom } = encodingNamed(newFileEncoding) ?? { name: 'UTF-8', bom: false };
    return { encoding: name, bom, lineEnding: newFileLineEnding === 'system' ? null : newFileLineEnding };
  }

  /** For the status bar. Empty if everything is fine. */
  get summary(): string {
    const [first, ...others] = this.problems;
    if (!first) return '';
    const more = others.length ? ` There ${others.length === 1 ? 'is 1 more problem' : `are ${others.length} more problems`}.` : '';
    return `settings.json, line ${first.line}: ${first.message}.${more}`;
  }

  /** One at a time, so that a check never sees half of a change. */
  #inTurn(action: () => Promise<void>): Promise<void> {
    const result = this.#last.then(action);
    this.#last = result.catch(() => {});
    return result;
  }

  async #read(): Promise<void> {
    const found = await this.#store.read().catch(() => null);
    if (found) this.#take(found);
  }

  #take({ text, mistake }: SettingsText): void {
    if (text === this.#text && mistake?.message === this.#mistake) return;
    const isFirst = this.#text === undefined;
    this.#text = text;
    this.#mistake = mistake?.message;
    this.isBroken = mistake !== null;
    if (mistake) {
      const used = isFirst ? 'The default settings are used' : 'The settings from before stay';
      this.#use(this.values, [{ line: mistake.line, message: `${mistake.message}. ${used} until this is fixed` }]);
      return;
    }
    const { values, problems, shortcutLines } = readValues(text ?? '{}');
    this.#shortcutLines = shortcutLines;
    this.#use(values, problems);
  }

  #use(values: Values, problems: Problem[]): void {
    const before = this.values;
    this.values = values;
    this.problems = problems;
    if (this.#commands && !this.isBroken) {
      const custom = customKeys(this.#commands.all(), values.shortcuts, isMac);
      this.#commands.setKeys(custom.keys);
      const wrong = custom.problems.map(({ id, message }) => ({ line: this.#shortcutLines.get(id) ?? 1, message }));
      this.problems = [...problems, ...wrong].sort((a, b) => a.line - b.line);
    }
    this.#changed(values, before);
  }
}
