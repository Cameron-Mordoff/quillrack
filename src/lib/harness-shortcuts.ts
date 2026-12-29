/**
 * Someone presses real shortcuts, and this counts who receives them: the page, the native menu or both.
 * Simulated keys would not do, because the question is how the system routes real ones.
 */
import type { EditorView } from '@codemirror/view';
import { Channel, invoke } from '@tauri-apps/api/core';

interface Step {
  shortcut: string;
  /** Whether the page claims the key, as the editor does for a command it knows. */
  claimed: boolean;
}

interface Outcome extends Step {
  page: number;
  menu: number;
  /** F5 and Ctrl+R must never reload the page, because that would lose unsaved text. */
  reloaded: boolean;
}

const mac = navigator.userAgent.includes('Mac');
const SHORTCUTS = ['Mod+S', 'Mod+O', 'Mod+N', 'Mod+W'];
const STEPS: Step[] = [
  ...SHORTCUTS.map((shortcut) => ({ shortcut, claimed: true })),
  ...SHORTCUTS.map((shortcut) => ({ shortcut, claimed: false })),
  { shortcut: 'Mod+R', claimed: false },
  // On a Mac, F5 is a system key.
  ...(mac ? [] : [{ shortcut: 'F5', claimed: false }]),
];
/** Not in the menu, so only the web view itself could react to them. */
const RELOAD = ['Mod+R', 'F5'];

const label = (shortcut: string) => shortcut.replace('Mod+', mac ? 'Cmd+' : 'Ctrl+');
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function matches(event: KeyboardEvent, shortcut: string): boolean {
  const mod = shortcut.startsWith('Mod+');
  const pressed = mac ? event.metaKey : event.ctrlKey;
  return pressed === mod && event.key.toLowerCase() === shortcut.replace('Mod+', '').toLowerCase();
}

/** The results so far live in session storage, which survives a reload of the page. */
const STORE = 'shortcut-outcomes';

export async function testShortcuts(view: EditorView): Promise<{ outcomes: Outcome[] }> {
  const outcomes = JSON.parse(sessionStorage.getItem(STORE) ?? '[]') as Outcome[];
  const store = () => sessionStorage.setItem(STORE, JSON.stringify(outcomes));

  let current: Outcome | undefined;
  window.addEventListener(
    'keydown',
    (event) => {
      if (!current || event.repeat || !matches(event, current.shortcut)) return;
      current.page++;
      // The app's own Open and Save must not run in this test.
      event.stopImmediatePropagation();
      if (current.claimed) event.preventDefault();
    },
    true,
  );
  const ran = new Channel<string>((id) => {
    if (current && id === current.shortcut) current.menu++;
  });
  const items = SHORTCUTS.map((id) => [id, id.replace('Mod+', 'CmdOrCtrl+')]);
  await invoke('harness_menu', { items, ran });

  const show = (line: string) =>
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: `Shortcut test\n\n${line}\n` } });

  for (const step of STEPS.slice(outcomes.length)) {
    show(`${outcomes.length + 1} of ${STEPS.length}: press ${label(step.shortcut)} once`);
    // Stored as reloaded, and corrected as soon as this page sees that it is still here.
    outcomes.push({ ...step, page: 0, menu: 0, reloaded: true });
    store();
    current = { ...step, page: 0, menu: 0, reloaded: false };
    const deadline = Date.now() + 45_000;
    while (current.page + current.menu === 0 && Date.now() < deadline) await wait(50);
    // Long enough for a second delivery or a reload to happen.
    await wait(RELOAD.includes(step.shortcut) ? 1500 : 600);
    outcomes[outcomes.length - 1] = current;
    current = undefined;
    store();
  }
  show('Done. This window closes by itself.');
  sessionStorage.removeItem(STORE);
  return { outcomes };
}
