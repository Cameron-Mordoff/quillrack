/** Checks that each shortcut runs its command exactly once, wherever the focus is. */
import type { EditorView } from '@codemirror/view';
import { isMac, keyParts, type CommandRegistry, type Source } from '../shared/commands';

const KEY_CODES: Record<string, number> = {
  Tab: 9,
  Enter: 13,
  PageUp: 33,
  PageDown: 34,
  ArrowUp: 38,
  ArrowDown: 40,
  F3: 114,
  '=': 187,
  ',': 188,
  '-': 189,
  '/': 191,
  '[': 219,
  '\\': 220,
  ']': 221,
};
/** What these keys type with Shift on the keyboards that CodeMirror knows. */
const SHIFTED: Record<string, string> = { '[': '{', ']': '}', '\\': '|' };
const OUTSIDE = 'select[aria-label="Encoding"]';
/** The names on the keys. In a sentence, "press CTRL+, once" looks like Ctrl and the plus key. */
const SPOKEN: Record<string, string> = {
  ...(isMac ? { Mod: 'CMD', Ctrl: 'CONTROL', Alt: 'OPTION' } : { Mod: 'CTRL' }),
  ',': 'COMMA',
  '=': 'EQUALS',
  '-': 'MINUS',
  '/': 'SLASH',
  '\\': 'BACKSLASH',
  '[': 'LEFT BRACKET [',
  ']': 'RIGHT BRACKET ]',
  '0': 'ZERO',
  ArrowUp: 'UP ARROW',
  ArrowDown: 'DOWN ARROW',
};

interface Step {
  /** A shortcut in CodeMirror's notation, or a place in the menu. */
  what: string;
  from: 'editor' | 'status bar' | 'menu';
  /** The command that has to run, if any. */
  expected?: string;
}

interface Outcome extends Step, Record<Source, number> {
  /** The command that ran. */
  command?: string;
  /** The last key that reached the page. */
  seen?: string;
  /** F5 and Ctrl+R must never reload the page, because that would lose unsaved text. */
  reloaded: boolean;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Replaces what every command does, so that a test only counts. Returns what puts it back. */
function intercept(commands: CommandRegistry, ran: (id: string, source: Source) => void): () => void {
  const originals = commands.all().map((command) => ({ command, run: command.run }));
  for (const { command } of originals) command.run = (source) => ran(command.id, source);
  return () => originals.forEach(({ command, run }) => (command.run = run));
}

/** With events made up inside the page. This cannot show what the system does with real keys. */
export function checkShortcuts(view: EditorView, commands: CommandRegistry): void {
  const outside = document.querySelector(OUTSIDE);
  if (!outside) throw new Error('No status bar');
  let ran: string[] = [];
  const restore = intercept(commands, (id) => ran.push(id));
  for (const command of commands.all()) {
    const key = commands.keyOf(command);
    if (!key) continue;
    const parts = keyParts(key);
    const name = parts.at(-1) ?? '';
    const shiftKey = parts.includes('Shift');
    for (const target of [view.contentDOM, outside]) {
      ran = [];
      const event = new KeyboardEvent('keydown', {
        key: shiftKey && name.length === 1 ? (SHIFTED[name] ?? name.toUpperCase()) : name,
        // CodeMirror looks up shifted letters by this, and real events always have it.
        keyCode: KEY_CODES[name] ?? name.toUpperCase().charCodeAt(0),
        ctrlKey: parts.includes(isMac ? 'Ctrl' : 'Mod') || parts.includes('Ctrl'),
        metaKey: isMac && parts.includes('Mod'),
        altKey: parts.includes('Alt'),
        shiftKey,
        bubbles: true,
        cancelable: true,
      });
      target.dispatchEvent(event);
      const place = target === outside ? 'the status bar' : 'the editor';
      if (ran.join() !== command.id) throw new Error(`${key} in ${place} ran: ${ran.join() || 'nothing'}`);
      // On a Mac the menu would run the command a second time.
      if (!event.defaultPrevented) throw new Error(`${key} in ${place} was not claimed`);
    }
  }
  restore();
}

/** The results so far live in session storage, which survives a reload of the page. */
const STORE = 'shortcut-outcomes';
const CLIPBOARD = 'Edit > Cut, then Edit > Paste';

/** `only` holds the first parts of command IDs. Without it, everything is tested. */
function guidedSteps(commands: CommandRegistry, only: string[]): Step[] {
  const keys = commands.all().flatMap((command) => {
    const what = commands.keyOf(command);
    return what ? { what, expected: command.id } : [];
  });
  if (only.length) {
    const chosen = keys.filter(({ expected }) => only.includes(expected) || only.includes(expected.split('.')[0] ?? ''));
    return chosen.map((key) => ({ ...key, from: 'editor' }));
  }
  return [
    ...keys.map((key) => ({ ...key, from: 'editor' }) as const),
    // A list has its own use for some keys. checkShortcuts covers the rest.
    ...keys
      .filter(({ what }) => ['Mod-s', 'Mod-z', 'Mod-a'].includes(what))
      .map((key) => ({ ...key, from: 'status bar' }) as const),
    // Not commands, so only the web view itself could react. On a Mac, F5 is a system key.
    { what: 'Mod-r', from: 'editor' },
    ...(isMac ? [] : [{ what: 'F5', from: 'editor' } as const]),
    { what: 'File > Save As…', from: 'menu', expected: 'file.saveAs' },
    { what: 'Format > Convert Line Endings > CRLF', from: 'menu', expected: 'lineEnding.crlf' },
    { what: CLIPBOARD, from: 'menu' },
  ];
}

/** Someone presses real keys and uses the real menu, because the question is what the system does. */
export async function testShortcuts(
  view: EditorView,
  commands: CommandRegistry,
  only: string[],
): Promise<{ outcomes: Outcome[] }> {
  const steps = guidedSteps(commands, only);
  const outcomes = JSON.parse(sessionStorage.getItem(STORE) ?? '[]') as Outcome[];
  const store = () => sessionStorage.setItem(STORE, JSON.stringify(outcomes));

  let current: Outcome | undefined;
  let pressed = false;
  intercept(commands, (id, source) => {
    if (!current) return;
    current.command = id;
    current[source]++;
  });
  window.addEventListener(
    'keydown',
    ({ key, ctrlKey, metaKey, shiftKey, altKey }) => {
      if (['Control', 'Meta', 'Shift', 'Alt'].includes(key)) return;
      pressed = true;
      const held = [ctrlKey && 'Ctrl', metaKey && 'Cmd', altKey && 'Alt', shiftKey && 'Shift', key];
      if (current) current.seen = held.filter(Boolean).join('+');
    },
    true,
  );

  const label = (key: string) =>
    keyParts(key)
      .map((part) => SPOKEN[part] ?? part.toUpperCase())
      .join('+');
  const show = (line: string) =>
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: `Shortcut test\n\n${line}\n` } });
  const waitFor = async (condition: () => boolean) => {
    const deadline = Date.now() + 45_000;
    while (!condition() && Date.now() < deadline) await wait(50);
    return condition();
  };

  for (const step of steps.slice(outcomes.length)) {
    const { what, from } = step;
    const task = from === 'menu' ? `use the mouse to choose ${what}` : `press ${label(what)} once`;
    show(`${outcomes.length + 1} of ${steps.length}: ${task}`);
    if (from === 'status bar') document.querySelector<HTMLElement>(OUTSIDE)?.focus();
    else view.focus();
    // Stored as reloaded, and corrected as soon as this page sees that it is still here.
    const outcome = { ...step, page: 0, menu: 0, reloaded: true };
    outcomes.push(outcome);
    store();
    const now: Outcome = (current = { ...outcome, reloaded: false });
    pressed = false;

    if (what === CLIPBOARD) {
      const all = view.state.doc.toString();
      const start = all.indexOf('Shortcut');
      view.dispatch({ selection: { anchor: start, head: start + 'Shortcut'.length } });
      now.expected = 'clipboard';
      const cut = await waitFor(() => !view.state.doc.toString().includes('Shortcut'));
      if (cut && (await waitFor(() => view.state.doc.toString() === all))) {
        now.command = 'clipboard';
        now.menu = 1;
      }
    } else {
      await waitFor(() => now.menu > 0 || (from !== 'menu' && pressed));
      // Long enough for a second delivery or a reload to happen.
      await wait(step.expected ? 600 : 1500);
    }
    outcomes[outcomes.length - 1] = now;
    current = undefined;
    store();
  }
  show('Done. This window closes by itself.');
  sessionStorage.removeItem(STORE);
  return { outcomes };
}
