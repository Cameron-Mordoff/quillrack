/** Runs one benchmark or test scenario inside the real app. Only in builds made with `--mode harness`. */
import { undo } from '@codemirror/commands';
import { forceParsing, syntaxTreeAvailable } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { invoke } from '@tauri-apps/api/core';
import { CONVERT_TO } from './encodings';
import type { CommandRegistry } from '../shared/commands';
import { checkShortcuts, testShortcuts } from './harness-shortcuts';
import type { Workspace } from './state/workspace.svelte';

type Scenario =
  | { kind: 'startup' }
  | { kind: 'open'; files: [string] }
  /**
   * `pace` is the pause after each character in ms. Zero means one character per frame.
   * `parseAhead` finishes parsing the whole file before typing starts.
   */
  | { kind: 'typing'; files: [string]; pace: number; parseAhead: boolean }
  | { kind: 'roundtrip'; files: string[] }
  /** `saveAs` holds what to answer in each save dialog, in order. An empty answer cancels. */
  | { kind: 'saveAs'; files: [string]; saveAs: string[] }
  /** Asks someone to press shortcuts. */
  | { kind: 'shortcuts' }
  /**
   * Adds `line` at the end and saves. The result holds the message the user would see.
   * `pause` is how long to wait in ms once the file is open, so the script can change it first.
   * `copy` uses Save As.
   */
  | { kind: 'append'; files: [string]; line: string; pause: number; copy?: boolean };

const INSERTS = 200;

const frame = () => new Promise<number>((resolve) => requestAnimationFrame(() => resolve(performance.now())));
const task = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Resolves once the browser has drawn a frame that includes everything done so far. */
async function painted(): Promise<number> {
  const drawn = await Promise.race([frame(), task(5000)]);
  if (drawn === undefined) throw new Error('No frame was drawn for 5 seconds. Is the window hidden or covered?');
  await task();
  return performance.now();
}

async function until(condition: () => boolean, what: string, seconds = 20): Promise<void> {
  const deadline = performance.now() + seconds * 1000;
  while (!condition()) {
    if (performance.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await task();
  }
}

/** What main.ts hands over. */
export interface App {
  workspace: Workspace;
  commands: CommandRegistry;
}
let app: App;

const text = (selector: string) => document.querySelector(selector)?.textContent ?? '';

const idle = () => until(() => !app.workspace.busy, 'the app to be idle');

/**
 * Runs a command the way the native menu does. Waits for the page to update, or the message from
 * the previous action would count as this one's.
 */
async function command(id: string): Promise<void> {
  app.commands.run(id, 'menu');
  await task();
}

function editor(): EditorView {
  const view = EditorView.findFromDOM(document.body);
  if (!view) throw new Error('No editor');
  return view;
}

function summary(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return { median: at(0.5), p95: at(0.95), worst: sorted.at(-1) };
}

/** Opens the file with the real command, and reads the marks that the workspace leaves. */
async function openFile(file: string, seconds?: number) {
  performance.clearMarks();
  const start = performance.now();
  await command('file.open');
  await until(() => text('.name') === file || text('.message') !== '', 'the file to open', seconds);
  if (text('.name') !== file) throw new Error(`Expected ${file}, got: ${text('.name')} ${text('.message')}`);
  const end = await painted();
  await idle();

  const mark = (name: string) => performance.getEntriesByName(name)[0]?.startTime ?? NaN;
  return {
    readAndCheck: mark('open:info') - start,
    transfer: mark('open:bytes') - mark('open:info'),
    decode: mark('open:text') - mark('open:bytes'),
    buildDocument: mark('open:shown') - mark('open:text'),
    firstPaint: end - mark('open:shown'),
    total: end - start,
  };
}

/** `seconds` is for when someone has to answer the save dialog. */
async function runSave(id: 'file.save' | 'file.saveAs' = 'file.save', seconds?: number): Promise<string> {
  await command(id);
  await until(() => !app.workspace.busy && text('.message') !== '', 'the save to finish', seconds);
  return text('.message');
}

async function save(expected = 'Saved'): Promise<number> {
  const start = performance.now();
  const message = await runSave();
  if (message !== expected) throw new Error(`Expected "${expected}", got "${message}"`);
  return performance.now() - start;
}

async function typeAt(view: EditorView, position: number, pace: number) {
  view.dispatch({ selection: { anchor: position }, scrollIntoView: true });
  for (let i = 0; i < 10; i++) await painted();

  const update: number[] = [];
  const work: number[] = [];
  const toNextFrame: number[] = [];
  for (let i = 0; i < INSERTS; i++) {
    // Frame callbacks run in the order they were requested: ours, CodeMirror's, ours.
    const frameStart = frame();
    const start = performance.now();
    const from = view.state.selection.main.head;
    view.dispatch({
      changes: { from, insert: 'x' },
      selection: { anchor: from + 1 },
      userEvent: 'input.type',
      scrollIntoView: true,
    });
    const updated = performance.now();
    const frameEnd = new Promise<number>((resolve) =>
      requestAnimationFrame(() => {
        view.contentDOM.getBoundingClientRect(); // Forces layout, so its cost is counted.
        resolve(performance.now());
      }),
    );
    const [began, ended] = await Promise.all([frameStart, frameEnd]);
    await task();
    update.push(updated - start);
    work.push(updated - start + (ended - began));
    toNextFrame.push(performance.now() - start);
    if (pace) await task(pace);
  }
  // How many characters went by before the parser caught up and typing became cheap.
  const slow = work.filter((ms) => ms > 16).length;
  const parsed = syntaxTreeAvailable(view.state, view.state.selection.main.head);
  return { update: summary(update), work: summary(work), toNextFrame: summary(toNextFrame), slow, parsed };
}

/** Parses in slices of 25 ms, as an idle task would. Returns how long it took and the longest slice. */
async function parseAhead(view: EditorView) {
  const start = performance.now();
  let longest = 0;
  for (let done = false; !done; await task()) {
    const slice = performance.now();
    done = forceParsing(view, view.state.doc.length, 25);
    longest = Math.max(longest, performance.now() - slice);
    if (slice - start > 20_000) throw new Error('Parsing ahead did not finish in 20 seconds');
  }
  return { total: performance.now() - start, longest };
}

/** What a list in the status bar shows for the open file. */
const shown = (list: string) => text(`select[aria-label="${list}"] option`);

/**
 * Picks from a list in the status bar, as a user would. Returns false if it is not offered.
 * `meanwhile` runs while the app is still working on it.
 */
async function pick(name: string, group: string, label: string, meanwhile = () => {}): Promise<boolean> {
  const list = document.querySelector<HTMLSelectElement>(`select[aria-label="${name}"]`);
  const options = list?.querySelectorAll<HTMLOptionElement>(`optgroup[label="${group}"] option`) ?? [];
  const option = [...options].find((option) => option.label === label);
  if (!list || !option) return false;
  list.value = option.value;
  // Svelte listens at the root of the page, so the event has to bubble like a real one.
  list.dispatchEvent(new Event('change', { bubbles: true }));
  meanwhile();
  await task();
  await idle();
  return true;
}

/** Saves the file as UTF-16 and then in its own encoding again. */
async function convertAndBack() {
  const original = shown('Encoding');
  const other = original === 'UTF-16 LE with BOM' ? 'UTF-8' : 'UTF-16 LE with BOM';
  if (!CONVERT_TO.some((choice) => choice.label === original)) return;
  for (const label of [other, original]) {
    if (!(await pick('Encoding', 'Convert to', label))) throw new Error(`Cannot convert to ${label}`);
    // One of the two always has a BOM the other lacks, so even an empty file must be written.
    await save();
  }
}

/** Saves the file with every other line ending, and undoes that each time. */
async function convertLineEndingsAndUndo() {
  const view = editor();
  const original = shown('Line endings');
  for (const label of ['LF', 'CRLF', 'CR']) {
    if (label === original) continue;
    if (!(await pick('Line endings', 'Convert to', label))) throw new Error(`Cannot convert to ${label}`);
    if (shown('Line endings') !== label) throw new Error(`Still shows ${shown('Line endings')}, not ${label}`);
    // Without line breaks there is nothing to change.
    const expected = view.state.doc.lines > 1 ? 'Saved' : 'No changes to save';
    await save(expected);
    undo(view);
    await task();
    if (shown('Line endings') !== original) throw new Error(`Undo did not bring back ${original}`);
    await save(expected);
  }
}

/** Reopening a file with the encoding it already has must show the same text, and block typing meanwhile. */
async function reopenAsIs() {
  const view = editor();
  const { doc } = view.state;
  const label = shown('Encoding').replace(' with BOM', '');
  const offered = await pick('Encoding', 'Reopen with', label, () => {
    if (!view.state.readOnly) throw new Error('Typing is possible while the file is being reopened');
  });
  if (!offered) throw new Error(`Cannot reopen with ${label}`);
  if (!view.state.doc.eq(doc)) throw new Error('Reopening with the same encoding changed the text');
  if (view.state.readOnly) throw new Error('The file is still read-only after reopening');
}

/**
 * For every file: an unedited save writes nothing, an edit saves, and undoing it saves too.
 * So does converting its line endings or its encoding, and back.
 * scripts/e2e.mjs then checks that the bytes on disk are what they were.
 */
async function roundTrip(files: string[]) {
  const editable: string[] = [];
  for (const file of files) {
    await openFile(file);
    if (text('.read-only')) {
      const message = await runSave();
      if (!message.includes('is open read-only')) throw new Error(`Saving a read-only file says: ${message}`);
      continue;
    }
    await save('No changes to save');
    const view = editor();
    view.dispatch({ changes: { from: view.state.doc.length, insert: '\nedited' }, userEvent: 'input.type' });
    await save();
    undo(view);
    await save();
    await convertLineEndingsAndUndo();
    await convertAndBack();
    await reopenAsIs();
    editable.push(file);
  }
  return { editable };
}

/** New files, Save As, a cancelled dialog and replacing an existing file. Returns what the user sees. */
async function saveAs(files: [string], answers: string[]) {
  const [created, , copied, replaced] = answers;
  const view = editor();
  const type = (insert: string) =>
    view.dispatch({ changes: { from: view.state.doc.length, insert }, userEvent: 'input.type' });
  const expectName = (name: string | undefined) => {
    if (text('.name') !== name) throw new Error(`Expected ${name}, got ${text('.name')}`);
  };

  expectName('Untitled');
  type('hello\n');
  await save(); // Has no name yet, so this must ask for one.
  expectName(created);
  type('again\n');
  await save();

  await command('file.new');
  await idle();
  expectName('Untitled');
  if (view.state.doc.length) throw new Error('The new file is not empty');
  type('kept');
  await command('file.save'); // Cancelled.
  await idle();
  expectName('Untitled (edited)');
  if (text('.message')) throw new Error(`Cancelling says: ${text('.message')}`);
  undo(view);

  await openFile(files[0]);
  type('copy\n');
  if ((await runSave('file.saveAs')) !== 'Saved') throw new Error(text('.message'));
  expectName(copied);
  type('more\n');
  await save();
  if ((await runSave('file.saveAs')) !== 'Saved') throw new Error(text('.message'));
  expectName(replaced);
  await save('No changes to save');
}

async function run(scenario: Scenario): Promise<object> {
  if (scenario.kind === 'startup') return {};

  if (scenario.kind === 'roundtrip') {
    // Such as a menu that could not be shown.
    if (text('.message')) throw new Error(`The app starts with a message: ${text('.message')}`);
    checkShortcuts(editor(), app.commands);
    return roundTrip(scenario.files);
  }

  if (scenario.kind === 'saveAs') {
    await saveAs(scenario.files, scenario.saveAs);
    return {};
  }

  if (scenario.kind === 'shortcuts') return testShortcuts(editor(), app.commands);

  if (scenario.kind === 'append') {
    await openFile(scenario.files[0], 300); // Someone may have to pick it in the dialog.
    await task(scenario.pause);
    const view = editor();
    const insert = `${scenario.line}\n`;
    view.dispatch({ changes: { from: view.state.doc.length, insert }, userEvent: 'input.type' });
    const message = scenario.copy ? await runSave('file.saveAs', 300) : await runSave();
    return { message, name: text('.name') };
  }

  const open = await openFile(scenario.files[0]);
  const view = editor();
  if (scenario.kind === 'open') {
    const start = performance.now();
    view.dispatch({ selection: { anchor: view.state.doc.length }, scrollIntoView: true });
    const scrollToEnd = (await painted()) - start;
    view.dispatch({ changes: { from: 0, insert: ' ' }, userEvent: 'input.type' });
    return { open, scrollToEnd, save: await save() };
  }

  const { doc } = view.state;
  return {
    parseAhead: scenario.parseAhead ? await parseAhead(view) : undefined,
    start: await typeAt(view, 0, scenario.pace),
    middle: await typeAt(view, doc.lineAt(Math.floor(doc.length / 2)).to, scenario.pace),
    end: await typeAt(view, view.state.doc.length, scenario.pace),
  };
}

/** `ready` is the wall-clock time at which the empty editor had been drawn and focused. */
export async function runHarness(ready: number, handedOver: App): Promise<void> {
  app = handedOver;
  const scenario = await invoke<string | null>('harness_scenario');
  if (!scenario) return;
  const context = {
    ready,
    focused: editor().hasFocus,
    userAgent: navigator.userAgent,
    visible: document.visibilityState === 'visible',
  };
  const result = await run(JSON.parse(scenario) as Scenario).catch((error: unknown) => ({ error: String(error) }));
  await invoke('harness_report', { report: JSON.stringify({ ...context, ...result }) });
}
