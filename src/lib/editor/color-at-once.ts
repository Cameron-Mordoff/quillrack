/**
 * CodeMirror colors the first 3,000 characters of a text, and what comes into view later only after a
 * pause: 0.1 seconds in Chromium, and up to a second in Safari. This does it before the text is drawn.
 */
import { ensureSyntaxTree, syntaxTreeAvailable } from '@codemirror/language';
import { ViewPlugin, type EditorView, type PluginValue, type ViewUpdate } from '@codemirror/view';

/** In ms per frame, so that scrolling stays smooth. Enough for about 30 KB of TypeScript, or 100 KB of JSON. */
const BUDGET = 10;

/** Only the tests use it directly. */
export class ColorAtOnce implements PluginValue {
  readonly #view: EditorView;
  #isPlanned = false;
  #frame = 0;

  constructor(view: EditorView) {
    this.#view = view;
    this.#plan();
  }

  update({ docChanged }: ViewUpdate): void {
    // CodeMirror colors what someone types by itself, and more work would slow it down.
    if (docChanged) this.#cancel();
    else this.#plan();
  }

  destroy(): void {
    this.#cancel();
  }

  #cancel(): void {
    this.#isPlanned = false;
    cancelAnimationFrame(this.#frame);
  }

  #plan(): void {
    const { state, viewport } = this.#view;
    if (this.#isPlanned || syntaxTreeAvailable(state, viewport.to)) return;
    this.#isPlanned = true;
    // An update has to end before the next one. This still runs before the browser draws.
    queueMicrotask(this.#work);
  }

  readonly #work = (): void => {
    if (!this.#isPlanned) return;
    const { state, viewport } = this.#view;
    if (ensureSyntaxTree(state, viewport.to, BUDGET)) {
      // An empty change shows what the parser has now. Something may still be missing, such as a language
      // inside another one that has to load. So this must not plan the next try, or it would never end.
      this.#view.dispatch({});
      this.#isPlanned = false;
    } else {
      this.#frame = requestAnimationFrame(this.#work);
    }
  };
}

export const colorAtOnce = ViewPlugin.fromClass(ColorAtOnce);
