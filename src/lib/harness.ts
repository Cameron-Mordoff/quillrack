/** Runs one benchmark or test scenario inside the real app. Only in builds made with `--mode harness`. */
import { undo } from '@codemirror/commands';
import { forceParsing, language, syntaxTreeAvailable } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { invoke } from '@tauri-apps/api/core';
import { CONVERT_TO } from './encodings';
import { contents, fileText } from './editor/line-endings';
import { isMac, type CommandRegistry } from '../shared/commands';
import { checkShortcuts, testShortcuts } from './harness-shortcuts';
import type { Search } from './search/search.svelte';
import type { Workspace } from './state/workspace.svelte';

type Scenario =
  /** `shownAfter` in the result is how long after the first frame the text of the tab was visible. */
  | { kind: 'startup' }
  /** Opens all the files, and measures the last one. */
  | { kind: 'open'; files: string[] }
  /**
   * `pace` is the pause after each character in ms. Zero means one character per frame.
   * `parseAhead` finishes parsing the whole file before typing starts.
   */
  | { kind: 'typing'; files: [string]; pace: number; parseAhead: boolean }
  /** Types at the end of every file, at once and then again after a pause, in which the parser catches up. */
  | { kind: 'languages'; files: string[] }
  /** Another program adds a line to an open file, a few times. */
  | { kind: 'reload'; files: [string] }
  /** Searches, types with the search bar open, replaces everything and undoes that. */
  | { kind: 'search'; files: [string] }
  | { kind: 'roundtrip'; files: string[] }
  /** `saveAs` holds what to answer in each save dialog, in order. An empty answer cancels. */
  | { kind: 'saveAs'; files: [string]; saveAs: string[] }
  /** Several files at once, questions about unsaved changes, and closing. See scripts/e2e.mjs. */
  | { kind: 'tabs' }
  /** Asks someone to press shortcuts. */
  | { kind: 'shortcuts'; only: string[] }
  /**
   * Adds `line` at the end and saves. The result holds the message the user would see.
   * `pause` is how long to wait in ms once the file is open, so the script can change it first.
   * `copy` uses Save As, and then opens the file again, so that there are two tabs.
   * With `from`, someone drops the file on the window, or it is in the list of recent files.
   */
  | { kind: 'append'; files: [string]; line: string; pause: number; copy?: boolean; from?: 'drop' | 'recent' };

/** For the other e2e scripts. All of them report the tabs that came back. */
type RecoveryScenario =
  /** With `notices`, it waits until that many tabs say something. The app looks at the files after it loads the tabs. */
  | { kind: 'restored'; notices?: number }
  /** Goes on typing until the app is stopped. If no tabs came back, it opens the files first. */
  | { kind: 'keepTyping'; files: string[] }
  /** Changes every file, and returns once the recovery files are up to date. */
  | { kind: 'changeAll'; files: string[] }
  /** Saves every text that came back, undoes the change, and saves again. */
  | { kind: 'undoAll' }
  /** Presses the button that comes with the message. */
  | { kind: 'takeOffer' }
  | { kind: 'quit' }
  /** Runs these one after the other. See `sessionStep`. Quits at the end, unless one of them hangs. */
  | { kind: 'session'; steps: Step[] };

type Step =
  /** Any command, as if picked in the menu. Reports how many ms it took to show the result, under the name `took`. */
  | { command: string; took?: string }
  | { show: string }
  | { type: string }
  /** Puts the cursor and the top of the window at the start of these lines. */
  | { cursor: number; top: number }
  /** Moves the window: x, y, width, height and whether it is maximized. */
  | { place: WindowPlace }
  | { wait: number }
  /** Shows the window in these colors, for a screenshot. */
  | { colors: 'light' | 'dark' }
  /** Another program writes a file, or deletes it. `had` is the name to report the old contents under. */
  | { write: string; text: string | number[] | null; had?: string }
  /** Types into a field of the search bar, or presses a key there. */
  | { field: string; text: string }
  | { field: string; press: string; shift?: boolean; ctrl?: boolean; times?: number }
  /** Changes a field in the settings, as the user does. */
  | { set: string; to: string | number | boolean }
  /** Picks a language in the status bar. */
  | { choose: string }
  /** Scrolls down page by page, then to the end and the start. Reports what was drawn without colors, under this name. */
  | { scroll: string }
  /** Picks every language, one after the other. Fails if one of them does not load. */
  | { everyLanguage: true }
  /** Presses a key where the focus is. `code` is what the browser calls the key code. */
  | { key: string; code: number; ctrl?: boolean; shift?: boolean; alt?: boolean }
  /** Turns the mouse wheel over the text. */
  | { wheel: number; ctrl?: boolean }
  /** Clicks beside this line to fold or unfold it. */
  | { clickFold: number }
  /** Runs the second command while the first one is still at work. */
  | { command: string; meanwhile: string }
  /** Types into the command palette, or presses a key there. */
  | { palette: string; took?: string }
  | { inPalette: string; times?: number }
  /** Clicks on the choice with this name in the palette. */
  | { clickPalette: string }
  /** Clicks into the text, as far as the focus is concerned. */
  | { focusText: true }
  /** Drops these files or folders from the test folder on the window. */
  | { drop: string[] }
  /** Picks the recent file with this name in the menu. */
  | { openRecent: string }
  /** Selects a part of the text, as offsets. */
  | { select: [number, number] }
  /** Types at the end for this many ms, or at every cursor if there are several, and reports the longest time in which nothing else could happen. */
  | { typeFor: number }
  /**
   * Waits until all of this can be seen, as part of a longer text. Empty means nothing is shown there.
   * `byTimer` waits for the next regular check instead of asking for one.
   */
  | { until: Partial<Record<Place, string>>; byTimer?: boolean }
  /** Types while another program changes the file, this many times. */
  | { race: string; rounds: number }
  /** Reports what the user would see, under this name. */
  | { look: string }
  /** The system closes the window. `hang` keeps the page busy forever, so it cannot answer. */
  | { close: 'normal' | 'hang' };

type Place = 'text' | 'notice' | 'message' | 'bar' | 'language';

type WindowPlace = [number, number, number, number, boolean];

/** The file that `changeAll` also converts. */
const CONVERTED = 'lf.txt';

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
  search: Search;
  commands: CommandRegistry;
}
let app: App;

const text = (selector: string) => document.querySelector(selector)?.textContent ?? '';

const tabName = () => text('.tab.active .name').trim();

function expectTab(name: string | undefined, edited = false): void {
  const shown = `${tabName()}${document.querySelector('.tab.active.edited') ? ' (edited)' : ''}`;
  const expected = `${name}${edited ? ' (edited)' : ''}`;
  if (shown !== expected) throw new Error(`Expected the tab ${expected}, got ${shown}. ${text('.message')}`);
}

/** The color of a word. Marked brackets and whitespace have names that start with `cm-`. */
const COLORED = '.cm-line span[class]:not([class*="cm-"])';

/** Every language is loaded when it is first used. */
const hasColors = () => {
  const { description } = app.workspace.active.colors;
  const shown = editor().state.facet(language);
  return description ? shown !== null && shown === description.support?.language : shown === null;
};

async function idle(): Promise<void> {
  await until(() => !app.workspace.busy && !app.workspace.active.loading, 'the app to be idle');
  await until(hasColors, `the colors of ${app.workspace.active.colors.name}`);
}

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
  await until(() => tabName() === file || text('.message') !== '', 'the file to open', seconds);
  expectTab(file);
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

async function typeAt(view: EditorView, position: number, pace: number, inserts = INSERTS) {
  view.dispatch({ selection: { anchor: position }, scrollIntoView: true });
  for (let i = 0; i < 10; i++) await painted();

  const update: number[] = [];
  const work: number[] = [];
  const toNextFrame: number[] = [];
  for (let i = 0; i < inserts; i++) {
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

/** Picks from the list of languages. It has choices without a group. */
async function chooseLanguage(name: string): Promise<void> {
  const list = document.querySelector<HTMLSelectElement>('select[aria-label="Language"]');
  const option = [...(list?.options ?? [])].find(({ label, hidden }) => label === name && !hidden);
  if (!list || !option) throw new Error(`The language ${name} is not offered`);
  list.value = option.value;
  list.dispatchEvent(new Event('change', { bubbles: true }));
  await task();
  await idle();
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
    // Not after the last one, so that it stays visible.
    if (editable.length) await command('tab.close');
    await idle();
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

  expectTab('Untitled');
  type('hello\n');
  await save(); // Has no name yet, so this must ask for one.
  expectTab(created);
  type('again\n');
  await save();

  await command('file.new');
  await idle();
  expectTab('Untitled');
  if (view.state.doc.length) throw new Error('The new file is not empty');
  type('kept');
  await command('file.save'); // Cancelled.
  await idle();
  expectTab('Untitled', true);
  if (text('.message')) throw new Error(`Cancelling says: ${text('.message')}`);
  undo(view);

  await openFile(files[0]);
  type('copy\n');
  if ((await runSave('file.saveAs')) !== 'Saved') throw new Error(text('.message'));
  expectTab(copied);
  type('more\n');
  await save();
  if ((await runSave('file.saveAs')) !== 'Saved') throw new Error(text('.message'));
  expectTab(replaced);
  await save('No changes to save');
}

/** Drags a tab with the mouse to the middle of another one, and a little further. */
function dragTab(from: number, to: number): void {
  const elements = [...document.querySelectorAll('.tab')];
  const middle = (index: number) => {
    const { left, width } = elements[index]?.getBoundingClientRect() ?? new DOMRect();
    return left + width / 2;
  };
  const send = (target: EventTarget | undefined, type: string, clientX: number, buttons: number) =>
    target?.dispatchEvent(new PointerEvent(type, { clientX, buttons, button: 0, bubbles: true }));
  const end = middle(to) + Math.sign(to - from) * 2;
  send(elements[from], 'pointerdown', middle(from), 1);
  send(window, 'pointermove', end, 1);
  send(window, 'pointerup', end, 0);
}

/** scripts/e2e.mjs has the files, and the answers to each dialog in the same order as here. */
async function testTabs(): Promise<object> {
  const view = editor();
  const run = async (id: string) => {
    await command(id);
    await idle();
    await task();
  };
  const type = async (insert: string) => {
    view.dispatch({ changes: { from: view.state.doc.length, insert }, userEvent: 'input.type' });
    await task();
  };
  const expectTabs = (names: string, active: string, edited = false) => {
    const shown = [...document.querySelectorAll('.tab .name')].map((tab) => tab.textContent?.trim()).join();
    if (shown !== names) throw new Error(`Expected the tabs ${names}, got ${shown}. ${text('.message')}`);
    expectTab(active, edited);
  };
  const expectText = (expected: string) => {
    if (view.state.doc.toString() !== expected) throw new Error(`Wrong text in ${tabName()}`);
  };
  /** Asks for closing the way the system does. The page answers through the workspace. */
  const systemClose = async (quit: boolean) => {
    await invoke('harness_close', { quit, later: false });
    await task(100);
    await idle();
  };

  // The licenses open once, cannot be changed or saved, and are not a file to reopen later.
  for (let i = 0; i < 2; i++) await run('help.licenses');
  expectTabs('Third-Party Licenses', 'Third-Party Licenses');
  if (!view.state.readOnly || !text('.read-only')) throw new Error('The licenses can be edited');
  if (!view.state.doc.toString().includes('Mozilla Public License Version 2.0')) throw new Error('No license texts');
  if (!(await runSave()).includes('is open read-only')) throw new Error(`Saving says: ${text('.message')}`);
  await run('tab.close');
  await run('file.reopen');
  expectTabs('Untitled', 'Untitled');

  // Two files from one dialog. The first takes the place of the empty new file.
  await run('file.open');
  expectTabs('a.txt,long.txt', 'long.txt');
  const long = view.state.doc.toString();

  // Every tab has its own text, undo history, selection and scroll position.
  const anchor = view.state.doc.line(500).from;
  view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: 'center' }) });
  for (let i = 0; i < 5; i++) await painted();
  const { scrollTop } = view.scrollDOM;
  await type('edit');
  await run('tab.next');
  expectTabs('a.txt,long.txt', 'a.txt');
  const a = view.state.doc.toString();
  if (a === long) throw new Error('Both tabs have the same text');
  undo(view); // Must not reach into the other tab.
  expectText(a);
  await type('edit');
  undo(view);
  await task();
  expectTab('a.txt');
  await run('tab.previous');
  for (let i = 0; i < 5; i++) await painted();
  expectTab('long.txt', true);
  expectText(`${long}edit`);
  if (view.state.selection.main.head !== anchor) throw new Error('The cursor moved');
  const moved = Math.abs(view.scrollDOM.scrollTop - scrollTop);
  if (scrollTop < 1000 || moved > 2) throw new Error(`Scrolled from ${scrollTop} by ${moved}`);
  undo(view);
  await task();
  expectTab('long.txt');

  // A file that is open already gets no second tab.
  await run('file.open');
  expectTabs('a.txt,long.txt', 'a.txt');

  await run('tab.moveRight');
  expectTabs('long.txt,a.txt', 'a.txt');
  dragTab(0, 1);
  await task();
  expectTabs('a.txt,long.txt', 'long.txt');
  dragTab(1, 0);
  await task();
  expectTabs('long.txt,a.txt', 'long.txt');
  dragTab(0, 1);

  // Nothing is closed after Cancel, a cancelled save dialog or a save that fails.
  await run('file.new');
  await type('kept');
  expectTabs('a.txt,long.txt,Untitled', 'Untitled', true);
  for (const expected of ['', '', 'open in another tab']) {
    await run('tab.close');
    expectTabs('a.txt,long.txt,Untitled', 'Untitled', true);
    expectText('kept');
    const message = text('.message');
    if (expected ? !message.includes(expected) : message) throw new Error(`Expected "${expected}": ${message}`);
  }
  // Something typed while the question is open is not part of the answer, so it is asked again.
  app.commands.run('tab.close', 'menu'); // Don't Save, twice.
  await type('typed late');
  await idle();
  expectTabs('a.txt,long.txt', 'long.txt');

  await type('saved by closing\n');
  await run('tab.close'); // Save.
  expectTabs('a.txt', 'a.txt');
  await run('file.reopen');
  expectTabs('a.txt,long.txt', 'long.txt');
  expectText(`${long}saved by closing\n`);

  // Nothing can be kept in this test, so quitting asks about every tab, and one Cancel keeps them all.
  await type('second\n');
  await run('tab.next');
  await type('never saved\n');
  await systemClose(true); // Don't Save, then Cancel.
  expectTabs('a.txt,long.txt', 'long.txt', true);

  if (isMac) {
    // The app and its tabs stay open without a window, and nothing is asked.
    await run('window.close');
    await until(() => document.visibilityState === 'hidden', 'the window to close');
    expectTabs('a.txt,long.txt', 'long.txt', true);
  }
  // runHarness now quits: Don't Save for a.txt, then Save for long.txt.
  return { long: app.workspace.tabs[1] === app.workspace.active ? view.state.doc.toString() : '' };
}

const fields = () => [...document.querySelectorAll<HTMLInputElement>('.bar input')];

const settingsFields = () => [...document.querySelectorAll<HTMLInputElement>('aside :is(input, select)')];

/** What the settings change, and the settings screen if it is open. */
function lookAtSettings() {
  const { fontFamily, fontSize } = getComputedStyle(editor().scrollDOM);
  const { state, lineWrapping } = editor();
  return {
    colors: getComputedStyle(document.body).backgroundColor === 'rgb(255, 255, 255)' ? 'light' : 'dark',
    font: `${fontSize} ${fontFamily.split(',')[0]}`,
    tabWidth: state.tabSize,
    wraps: lineWrapping,
    fields: Object.fromEntries(
      settingsFields().map(({ name, type, checked, value }) => [name, type === 'checkbox' ? checked : value]),
    ),
    isLocked: document.querySelector('aside fieldset:disabled') !== null,
    problems: [...document.querySelectorAll('aside .problems p')].map((line) => line.textContent),
    newKey: app.commands.keyOf(app.commands.get('file.new')),
  };
}

/** What the user would find, without going to any tab. */
function look() {
  const { workspace } = app;
  const { state, scrollDOM } = editor();
  const top = editor().lineBlockAtHeight(scrollDOM.getBoundingClientRect().top - editor().documentTop);
  return {
    tabs: workspace.tabs.map((tab) => tab.file.name),
    shown: [...document.querySelectorAll('.tab .name')].map((tab) => tab.textContent?.trim()),
    active: workspace.active.file.name,
    waiting: workspace.tabs.filter((tab) => tab.isWaiting).map((tab) => tab.file.name),
    edited: workspace.tabs.filter((tab) => tab.edited).map((tab) => tab.file.name),
    pinned: document.querySelectorAll('.tab.pinned .pin').length,
    text: state.doc.length > 1000 ? state.doc.length : state.doc.toString(),
    encoding: workspace.active.file.encoding,
    readOnly: state.readOnly,
    cursor: state.doc.lineAt(state.selection.main.head).number,
    top: state.doc.lineAt(top.from).number,
    notice: text('.notice span'),
    buttons: [...document.querySelectorAll('.notice button')].map((button) => button.textContent.trim()),
    message: text('.message'),
    bar: text('.bar .status'),
    fields: fields().map(({ name, value }) => [name, value]),
    focus: document.activeElement instanceof HTMLInputElement ? document.activeElement.name : '',
    selected: state.sliceDoc(state.selection.main.from, state.selection.main.to),
    marked: [...document.querySelectorAll('.cm-search-match')].map((element) => element.textContent),
    hidden: document.visibilityState === 'hidden',
    isInText: document.activeElement === editor().contentDOM,
    /** While it is not, the page hears nothing about the focus. */
    isInFront: document.hasFocus(),
    lineEnding: workspace.active.lineEnding,
    language: shown('Language'),
    colors: state.facet(language) ? workspace.active.colors.id : '',
    isColored: document.querySelector(COLORED) !== null,
    bom: workspace.active.file.bom,
    indent: shown('Indentation'),
    position: text('.position'),
    zoom: [...document.querySelectorAll('footer button')].map((button) => button.textContent.trim()).join(),
    // What can be seen, where a folded part is one character.
    lines: state.doc.length > 1000 ? [] : [...document.querySelectorAll('.cm-line')].map((line) => line.textContent),
    brackets: [...document.querySelectorAll('.cm-matchingBracket')].map((element) => element.textContent),
    unmatched: [...document.querySelectorAll('.cm-nonmatchingBracket')].map((element) => element.textContent),
    whitespace: ['.cm-spaces', '.cm-tab', '.cm-other-space', '.cm-specialChar'].map(
      (selector) => document.querySelectorAll(selector).length,
    ),
    settings: lookAtSettings(),
    palette: lookAtPalette(),
  };
}

async function openRecent(name: string): Promise<void> {
  const recent = app.commands.passing.find(({ title }) => title === `Open Recent: ${name}`);
  if (!recent) throw new Error(`${name} is not a recent file`);
  await command(recent.id);
}

const paletteField = () => document.querySelector<HTMLInputElement>('.palette input');

/** Null if it is closed. */
function lookAtPalette() {
  if (!paletteField()) return null;
  const rows = [...document.querySelectorAll<HTMLElement>('.palette .row')];
  const part = (row: Element | undefined, name: string) => row?.querySelector(name)?.textContent ?? '';
  const titleOf = (row: HTMLElement) => part(row, '.title').replace(part(row, '.detail'), '');
  const active = rows.find((row) => row.classList.contains('active'));
  const [box, list] = [active, document.querySelector('.palette .list')].map((it) => it?.getBoundingClientRect());
  return {
    count: rows.length,
    first: rows.slice(0, 5).map(titleOf),
    marked: [...(rows[0]?.querySelectorAll('b') ?? [])].map((mark) => mark.textContent),
    active: active ? titleOf(active) : '',
    shortcut: part(active, 'kbd'),
    /** For screen readers. */
    announced: document.getElementById(paletteField()?.getAttribute('aria-activedescendant') ?? '') === active,
    isVisible: box !== undefined && list !== undefined && box.top >= list.top - 1 && box.bottom <= list.bottom + 1,
    empty: text('.palette p'),
  };
}

/** Every tab with its text, which loads all of them. */
async function openTabs() {
  const { workspace } = app;
  const { tabs, active } = workspace;
  const message = text('.message');
  for (const tab of tabs) {
    if (!tab.isWaiting) continue;
    workspace.activate(tab);
    await until(() => !tab.loading, `${tab.file.name} to load`);
  }
  workspace.activate(active);
  await task();
  const shown = tabs.map((tab) => ({
    name: tab.file.name,
    active: tab === active,
    edited: tab.edited,
    notice: tab.notice?.text ?? '',
    encoding: tab.file.encoding,
    bom: tab.file.bom,
    converted: tab.file.converted,
    lineEnding: tab.lineEnding,
    text: fileText(contents(tab === active ? editor().state : tab.state)),
  }));
  return { tabs: shown, message };
}

const append = (insert: string) => {
  const view = editor();
  view.dispatch({ changes: { from: view.state.doc.length, insert }, userEvent: 'input.type' });
};

/**
 * Types numbered lines with the time, a few in each tab, until the app is stopped. The script can
 * then see if one is missing, and how much typing was lost.
 */
async function keepTyping(): Promise<void> {
  const { tabs } = await openTabs();
  let number = tabs.flatMap((tab) => tab.text.match(/^#\d+ /gm) ?? []).length;
  for (;;) {
    for (let i = 0; i < 20; i++, await task(20)) append(`#${number++} ${Date.now()}\n`);
    await command('tab.next');
  }
}

const write = (name: string, text: string | number[] | null) => {
  const bytes = typeof text === 'string' ? [...new TextEncoder().encode(text)] : text;
  return invoke<string | null>('harness_write', { name, bytes });
};

/** As if the user came back to the window. Then the app looks at the files at once. */
const comeBack = () => void window.dispatchEvent(new Event('focus'));

/** How long it takes until a new line at the end shows up, and for how long nothing else can happen. */
async function measureReload(name: string): Promise<object> {
  await openFile(name);
  const [shown, blocked]: [number[], number[]] = [[], []];
  const begin = performance.now();
  for (let round = 0; ; round++) {
    const { length } = editor().state.doc;
    await invoke('harness_append', { name, line: `added ${round}` });
    const start = performance.now();
    let last = start;
    let longest = 0;
    while (editor().state.doc.length === length) {
      if (last - start > 60_000) throw new Error('The file was not reloaded');
      comeBack(); // Does nothing while the app leaves the file alone after the last reload.
      await task();
      const now = performance.now();
      longest = Math.max(longest, now - last);
      last = now;
    }
    shown.push(last - start);
    blocked.push(longest);
    const rest = 11 * (last - start);
    if (round === 9 || last - begin + rest > 30_000) break;
    // So that the next round measures only the reload, and not the rest before it.
    await task(rest);
  }
  return { rounds: shown.length, shown: summary(shown), blocked: summary(blocked) };
}

/** How long it takes until something can be seen, and for how long nothing else can happen meanwhile. */
async function measured(start: () => unknown, isDone: () => boolean): Promise<{ took: number; blocked: number }> {
  const began = performance.now();
  let last = began;
  let blocked = 0;
  await start();
  do {
    if (last - began > 30_000) throw new Error(`Timed out. The search bar says: ${text('.bar .status')}`);
    await task();
    const now = performance.now();
    blocked = Math.max(blocked, now - last);
    last = now;
  } while (!isDone());
  return { took: last - began, blocked };
}

async function measureSearch(name: string): Promise<object> {
  await openFile(name);
  const status = () => text('.bar .status');
  const search = (value: string) =>
    measured(
      () => app.search.change({ text: value }),
      () => / of \d/.test(status()),
    );
  // The first search also starts the worker and gives it the text.
  const first = await measured(
    () => {
      app.commands.run('search.replace', 'page');
      app.search.change({ text: 'warning' });
    },
    () => / of \d/.test(status()),
  );
  const literal = await search('error');
  const count = status();
  await command('searchBar.regex');
  const regex = await search('"srv-[a-z]+-\\d+"');
  await command('searchBar.regex');
  await search('error');
  const view = editor();
  const typing = await typeAt(view, view.state.doc.line(Math.ceil(view.state.doc.lines / 2)).to, 0);
  await until(() => !/Searching/.test(status()), 'the search after typing');

  app.search.replacement = 'problem';
  const { length } = view.state.doc;
  const replaceAll = await measured(
    () => command('searchBar.replaceAll'),
    () => status().startsWith('Replaced'),
  );
  const undone = await measured(
    () => undo(view),
    () => view.state.doc.length === length,
  );
  return { count, first, literal, regex, typing, replaceAll, undone };
}

/** Whatever happens first, a typed character is never lost, and the file is never overwritten. */
async function race(name: string, rounds: number): Promise<object> {
  let reloaded = 0;
  for (let round = 0; round < rounds; round++) {
    const before = editor().state.doc.toString();
    const theirs = `version ${round}\n`;
    await task(200); // After a reload, the app leaves a file alone for a moment.
    await write(name, theirs);
    comeBack();
    // Half of the time at once, which is before the reload.
    await task(round % 2 ? 0 : Math.random() * 25);
    append('!');
    const isSettled = () => text('.notice span') !== '' || editor().state.doc.toString() === `${theirs}!`;
    for (const end = performance.now() + 10_000; !isSettled() && performance.now() < end; await task(20)) comeBack();
    const now = editor().state.doc.toString();
    if (now === `${theirs}!`) reloaded++;
    else if (now !== `${before}!`) throw new Error(`Typing was lost: ${JSON.stringify([before, theirs, now])}`);
    // Back to a tab without unsaved changes.
    if (now === `${theirs}!`) await command('edit.undo');
    else await command('notice.reload');
    await until(() => editor().state.doc.toString() === theirs && !app.workspace.active.edited, 'the reload', 10);
    await idle();
  }
  return { race: { rounds, reloaded } };
}

async function typeFor(ms: number): Promise<object> {
  const start = performance.now();
  let last = start;
  let longest = 0;
  let typed = 0;
  while (last - start < ms) {
    const { state } = editor();
    if (state.selection.ranges.length > 1) editor().dispatch(state.replaceSelection('x'), { userEvent: 'input.type' });
    else append('x');
    typed++;
    await task(10);
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
  }
  return { typed, longest: Math.round(longest) };
}

/** Every line of the text needs something that has a color. */
async function scrollThrough(): Promise<{ pages: number; late: number; longest: number }> {
  const { scrollDOM } = editor();
  const { height, top, bottom } = scrollDOM.getBoundingClientRect();
  const plainLine = () => {
    const lines = [...document.querySelectorAll('.cm-line')];
    // The line with the cursor is always there, however far away it is.
    const visible = lines.filter((line) => {
      const place = line.getBoundingClientRect();
      return line.textContent && place.top < bottom && place.bottom > top;
    });
    return visible.find((line) => !line.querySelector(COLORED))?.textContent;
  };
  const result = { pages: 0, late: 0, longest: 0 };
  const go = async (top: number) => {
    scrollDOM.scrollTop = top;
    const start = await painted();
    result.pages++;
    const plain = plainLine();
    if (plain === undefined) return;
    result.late++;
    await until(() => plainLine() === undefined, `the colors of page ${result.pages}, such as ${plain}`);
    result.longest = Math.max(result.longest, Math.round(performance.now() - start));
  };
  for (let page = 1; page <= 20; page++) await go(page * height);
  await go(scrollDOM.scrollHeight);
  await go(0);
  return result;
}

async function sessionStep(step: Step): Promise<object> {
  const { workspace } = app;
  if ('write' in step) {
    const before = await write(step.write, step.text);
    return step.had ? { [step.had]: before } : {};
  }
  if ('race' in step) return race(step.race, step.rounds);
  if ('until' in step) {
    const wanted = Object.entries(step.until) as [Place, string][];
    const isThere = () => {
      const now = look();
      return wanted.every(([where, part]) => (part ? String(now[where]).includes(part) : !now[where]));
    };
    for (const end = performance.now() + 10_000; !isThere(); await task(100)) {
      if (performance.now() > end) throw new Error(`Expected ${JSON.stringify(step.until)}: ${JSON.stringify(look())}`);
      if (!step.byTimer) comeBack();
    }
  }
  if ('command' in step) {
    const start = performance.now();
    if ('meanwhile' in step) app.commands.run(step.command, 'menu');
    await command('meanwhile' in step ? step.meanwhile : step.command);
    if ('took' in step && step.took) return { [step.took]: Math.round((await painted()) - start) };
  }
  if ('show' in step) {
    const tab = workspace.tabs.find(({ file }) => file.name === step.show);
    if (!tab) throw new Error(`There is no tab ${step.show}`);
    workspace.activate(tab);
  }
  if ('type' in step) append(step.type);
  if ('field' in step) {
    const field = fields().find(({ name }) => name === step.field);
    if (!field) throw new Error(`There is no field ${step.field}`);
    if ('text' in step) {
      field.value = step.text;
      field.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      const event = { key: step.press, shiftKey: step.shift, ctrlKey: step.ctrl, bubbles: true, cancelable: true };
      for (let i = 0; i < (step.times ?? 1); i++) field.dispatchEvent(new KeyboardEvent('keydown', event));
    }
  }
  if ('set' in step) {
    const field = settingsFields().find(({ name }) => name === step.set);
    if (!field || field.matches(':disabled')) throw new Error(`The setting ${step.set} cannot be changed`);
    if (typeof step.to === 'boolean') field.checked = step.to;
    else field.value = String(step.to);
    field.dispatchEvent(new Event('change', { bubbles: true }));
    await task(200); // Until it is in the file.
  }
  if ('key' in step) {
    const { key, code: keyCode, ctrl: ctrlKey, shift: shiftKey, alt: altKey } = step;
    const event = { key, keyCode, ctrlKey, shiftKey, altKey, bubbles: true, cancelable: true };
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', event));
  }
  if ('wheel' in step) {
    const event = { deltaY: step.wheel, ctrlKey: step.ctrl, bubbles: true, cancelable: true };
    document.querySelector('.cm-line')?.dispatchEvent(new WheelEvent('wheel', event));
  }
  if ('clickFold' in step) {
    const { state } = editor();
    const { top } = editor().lineBlockAt(state.doc.line(step.clickFold).from);
    const marks = [...document.querySelectorAll('.cm-foldGutter .cm-gutterElement span')];
    const mark = marks.find((element) => {
      const place = element.getBoundingClientRect();
      const y = top + editor().documentTop;
      return place.top >= y && place.top < y + editor().defaultLineHeight;
    });
    if (!mark) throw new Error(`Line ${step.clickFold} cannot be folded`);
    mark.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientY: mark.getBoundingClientRect().top }));
  }
  if ('select' in step) {
    const [anchor, head] = step.select;
    editor().dispatch({ selection: { anchor, head } });
  }
  if ('palette' in step || 'inPalette' in step) {
    const field = paletteField();
    if (!field) throw new Error('The palette is not open');
    if ('palette' in step) {
      const start = performance.now();
      field.value = step.palette;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      if (step.took) return { [step.took]: Math.round((await painted()) - start) };
    } else {
      const event = { key: step.inPalette, bubbles: true, cancelable: true };
      for (let i = 0; i < (step.times ?? 1); i++) field.dispatchEvent(new KeyboardEvent('keydown', event));
    }
  }
  if ('clickPalette' in step) {
    const rows = [...document.querySelectorAll<HTMLElement>('.palette .row')];
    const row = rows.find((it) => it.textContent.trim().startsWith(step.clickPalette));
    if (!row) throw new Error(`The palette does not have ${step.clickPalette}`);
    row.click();
  }
  if ('focusText' in step) editor().contentDOM.focus();
  if ('drop' in step) await invoke('harness_drop', { names: step.drop });
  if ('openRecent' in step) await openRecent(step.openRecent);
  if ('typeFor' in step) return typeFor(step.typeFor);
  if ('choose' in step) await chooseLanguage(step.choose);
  if ('scroll' in step) return { [step.scroll]: await scrollThrough() };
  if ('everyLanguage' in step) {
    const choices = app.commands.group('language').map(({ id, label }) => ({ id, label }));
    for (const { id, label } of choices) {
      await command(id);
      await idle();
      const now = shown('Language');
      if (id !== 'language.automatic' && now !== label) throw new Error(`The status bar shows ${now}, not ${label}`);
    }
    return { languages: choices.length };
  }
  if ('cursor' in step) {
    const view = editor();
    const start = (line: number) => view.state.doc.line(line).from;
    view.dispatch({
      selection: { anchor: start(step.cursor) },
      effects: EditorView.scrollIntoView(start(step.top), { y: 'start', yMargin: 0 }),
    });
  }
  if ('wait' in step) await task(step.wait);
  if ('colors' in step) document.documentElement.style.colorScheme = step.colors;
  await task();
  await idle();
  if (!document.hidden) for (let i = 0; i < 3; i++) await painted();
  if ('place' in step) await invoke('harness_place', { to: step.place });
  if ('look' in step) {
    const place = await invoke('harness_place', { to: null });
    const checked = await invoke('harness_checked');
    const recent = await invoke('harness_submenu', { id: 'recent' });
    return { [step.look]: { ...look(), place, checked, recent } };
  }
  return {};
}

async function testRecovery(scenario: RecoveryScenario): Promise<object> {
  const { workspace } = app;
  if (scenario.kind === 'session') {
    let result = {};
    for (const [index, step] of scenario.steps.entries()) {
      const seen = await sessionStep(step).catch((error: unknown) => {
        throw new Error(`Step ${index + 1}, ${JSON.stringify(step).slice(0, 80)}: ${String(error)}`);
      });
      result = { ...result, ...seen };
    }
    return result;
  }
  const restored = await openTabs();
  switch (scenario.kind) {
    case 'restored': {
      const { notices = 0 } = scenario;
      if (!notices) return restored;
      await until(() => workspace.tabs.filter(({ notice }) => notice).length >= notices, `${notices} notices`);
      return await openTabs();
    }

    case 'quit':
      return restored;

    case 'keepTyping':
      if (restored.tabs.length > 1) return restored;
      append('new file\n');
      for (const file of scenario.files) await openFile(file);
      return await openTabs();

    case 'changeAll':
      for (const file of scenario.files) {
        await openFile(file);
        if (!workspace.active.file.readOnly) append('\nchanged');
        if (file === CONVERTED) await pick('Encoding', 'Convert to', 'UTF-16 LE with BOM');
      }
      await task(3000);
      return await openTabs();

    case 'undoAll':
      for (const tab of workspace.tabs) {
        workspace.activate(tab);
        await task();
        if (!tab.edited) continue;
        await save();
        undo(editor());
        if (tab.file.name === CONVERTED) await pick('Encoding', 'Convert to', 'UTF-8');
        await task();
        await save();
      }
      return restored;

    case 'takeOffer':
      document.querySelector<HTMLButtonElement>('footer button')?.click();
      await task();
      await idle();
      return { ...restored, after: await openTabs() };
  }
}

async function run(scenario: Scenario | RecoveryScenario): Promise<object> {
  await idle(); // The visible tab loads first.
  if (scenario.kind === 'startup') return { shownAt: (await painted()) + performance.timeOrigin };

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

  if (scenario.kind === 'shortcuts') return testShortcuts(editor(), app.commands, scenario.only);

  if (scenario.kind === 'append') {
    const [name] = scenario.files;
    if (scenario.from === 'recent') await openRecent(name);
    else if (!scenario.from) await openFile(name, 300); // Someone may have to pick it in the dialog.
    await until(() => tabName() === name, `${name} to open`, scenario.from ? 300 : 20);
    await idle();
    await task(scenario.pause);
    const view = editor();
    const insert = `${scenario.line}\n`;
    view.dispatch({ changes: { from: view.state.doc.length, insert }, userEvent: 'input.type' });
    const message = scenario.copy ? await runSave('file.saveAs', 300) : await runSave();
    const result = { message, name: tabName() };
    if (scenario.copy) {
      await command('file.open');
      await idle();
      await task(3000); // Until the session is written down.
    }
    return result;
  }

  if (scenario.kind === 'tabs') return testTabs();

  if (scenario.kind === 'reload') return measureReload(scenario.files[0]);
  if (scenario.kind === 'search') return measureSearch(scenario.files[0]);

  if (scenario.kind === 'languages') {
    const results: Record<string, object> = {};
    for (const file of scenario.files) {
      await openFile(file);
      const view = editor();
      const first = await typeAt(view, view.state.doc.length, 0, 50);
      const paused = performance.now();
      const isParsed = () => syntaxTreeAvailable(view.state, view.state.doc.length);
      while (!isParsed() && performance.now() - paused < 5000) await task(20);
      const pause = performance.now() - paused;
      const then = await typeAt(view, view.state.doc.length, 0, 100);
      results[file] = { language: shown('Language'), first: first.work, pause, then: then.work };
      while (app.workspace.active.edited) await command('edit.undo');
    }
    return results;
  }

  if (scenario.kind !== 'open' && scenario.kind !== 'typing') return testRecovery(scenario);

  for (const file of scenario.files.slice(0, -1)) await openFile(file);
  const open = await openFile(scenario.files.at(-1) ?? '');
  const view = editor();
  if (scenario.kind === 'open') {
    const start = performance.now();
    view.dispatch({ selection: { anchor: view.state.doc.length }, scrollIntoView: true });
    const scrollToEnd = (await painted()) - start;
    view.dispatch({ changes: { from: 0, insert: ' ' }, userEvent: 'input.type' });
    return { open, scrollToEnd, save: await save() };
  }

  // A long text has colors only if the user picks the language.
  if (app.workspace.active.isTooLong) await chooseLanguage(app.workspace.active.language.name);
  const { doc } = view.state;
  return {
    parseAhead: scenario.parseAhead ? await parseAhead(view) : undefined,
    start: await typeAt(view, 0, scenario.pace),
    middle: await typeAt(view, doc.lineAt(Math.floor(doc.length / 2)).to, scenario.pace),
    end: await typeAt(view, view.state.doc.length, scenario.pace),
  };
}

async function endSession(last: Step | undefined): Promise<void> {
  if (!last || !('close' in last)) return command('app.quit');
  const hangs = last.close === 'hang';
  await invoke('harness_close', { quit: true, later: hangs });
  while (hangs);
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
  const parsed = JSON.parse(scenario) as Scenario | RecoveryScenario;
  const result = await run(parsed).catch((error: unknown) => ({ error: String(error) }));
  await invoke('harness_report', { report: JSON.stringify({ ...context, ...result }) });
  if (parsed.kind === 'tabs') await invoke('harness_close', { quit: true, later: false });
  if (parsed.kind === 'quit') await command('app.quit');
  if (parsed.kind === 'session') await endSession(parsed.steps.at(-1));
  if (parsed.kind === 'keepTyping') await keepTyping();
}
