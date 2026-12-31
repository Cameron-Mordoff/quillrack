import { clearRecentFiles, noteCommand, readRecent, type RecentFile, type RecentLists } from '../ipc';

/** What was used last. Rust keeps it, and this is what the menu and the palette show. */
export class Recent {
  files: readonly RecentFile[];
  /** The IDs of the commands that were picked in the palette, the last one first. */
  commands: readonly string[];
  #changed = () => {};

  constructor({ files, commands }: RecentLists) {
    this.files = files;
    this.commands = commands;
  }

  /** `changed` hears when there are other files. */
  connect(changed: () => void): void {
    this.#changed = changed;
  }

  /** For after a file was opened or got its name. */
  async refresh(): Promise<void> {
    const { files } = await readRecent();
    const isSame = JSON.stringify(files) === JSON.stringify(this.files);
    this.files = files;
    if (!isSame) this.#changed();
  }

  async clear(): Promise<void> {
    await clearRecentFiles();
    await this.refresh();
  }

  note(id: string): void {
    this.commands = [id, ...this.commands.filter((other) => other !== id)];
    void noteCommand(id);
  }
}
