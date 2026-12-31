/** Shows what was found. Only the visible part of the text gets decorations, because there can be millions. */
import { StateEffect, type Extension, type Range, type Text } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import type { Scope } from './engine';
import { countOf, endOf, firstEndingFrom, startOf } from './matches';

export interface Shown {
  /** The text that the positions belong to. */
  doc: Text;
  positions: Int32Array;
}

export interface Source {
  /** The editor has another text now, such as that of another tab. */
  attached(view: EditorView): void;
  updated(update: ViewUpdate): void;
  /** Nothing if the matches should not be visible. */
  readonly shown: Shown | undefined;
  /** The part that is searched, if it is not the whole text. */
  readonly scope: Scope | null;
}

/** Something about the source is different, but not the text. */
export const redraw = StateEffect.define<null>();

/** An empty match, such as one of `^`, is a thin line. */
class Mark extends WidgetType {
  override eq(): boolean {
    return true;
  }
  toDOM(): HTMLElement {
    const element = document.createElement('span');
    element.className = 'cm-search-empty';
    return element;
  }
}

const match = Decoration.mark({ class: 'cm-search-match' });
const current = Decoration.mark({ class: 'cm-search-match cm-search-current' });
const empty = Decoration.widget({ widget: new Mark(), side: -1 });
const inside = Decoration.mark({ class: 'cm-search-scope' });

function decorate({ state, visibleRanges }: EditorView, { shown, scope }: Source): DecorationSet {
  if (!shown || shown.doc !== state.doc) return Decoration.none;
  const { positions } = shown;
  const { main } = state.selection;
  const ranges: Range<Decoration>[] = [];
  for (const visible of visibleRanges) {
    const add = (decoration: Decoration, from: number, to: number) => {
      // One line can have millions of characters.
      const [start, end] = [Math.max(from, visible.from), Math.min(to, visible.to)];
      if (start < end) ranges.push(decoration.range(start, end));
    };
    if (scope) add(inside, scope.from, scope.to);
    for (let i = firstEndingFrom(positions, visible.from); i < countOf(positions); i++) {
      const [from, to] = [startOf(positions, i), endOf(positions, i)];
      if (from > visible.to) break;
      if (from === to) ranges.push(empty.range(from));
      else add(from === main.from && to === main.to ? current : match, from, to);
    }
  }
  return Decoration.set(ranges, true);
}

const theme = EditorView.baseTheme({
  '.cm-search-match': { backgroundColor: 'var(--match)' },
  '.cm-search-current': { backgroundColor: 'var(--match-current)', outline: '1px solid var(--match-border)' },
  '.cm-search-empty': { borderLeft: '2px solid var(--match-border)', marginRight: '-2px' },
  '.cm-search-scope': { backgroundColor: 'var(--scope)' },
});

export function searchHighlights(source: Source): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        source.attached(view);
        this.decorations = decorate(view, source);
      }
      update(update: ViewUpdate) {
        source.updated(update);
        const { docChanged, viewportChanged, selectionSet, transactions, changes, view } = update;
        // Until the new text has been searched, the old matches move along with it.
        if (docChanged) this.decorations = this.decorations.map(changes);
        const isAsked = transactions.some(({ effects }) => effects.some((effect) => effect.is(redraw)));
        const isKnown = source.shown?.doc === view.state.doc;
        if (isAsked || (isKnown && (viewportChanged || selectionSet))) this.decorations = decorate(view, source);
      }
    },
    { decorations: ({ decorations }) => decorations },
  );
  return [plugin, theme];
}
