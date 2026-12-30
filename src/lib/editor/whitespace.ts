/**
 * Shows spaces, tabs, and what else nobody can see. Text from a website often has special spaces in it,
 * which YAML, PowerShell and others do not take for spaces.
 */
import type { Extension } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  highlightSpecialChars,
  MatchDecorator,
  ViewPlugin,
  type DecorationSet,
  type PluginValue,
  type ViewUpdate,
} from '@codemirror/view';

const SPACES = Decoration.mark({ class: 'cm-spaces' });
const TAB = Decoration.mark({ class: 'cm-tab' });
const OTHER = Decoration.mark({ class: 'cm-other-space', attributes: { title: 'This is not a normal space' } });

const matcher = new MatchDecorator({
  // All white space apart from line breaks, and apart from what `highlightSpecialChars` shows.
  regexp: / +|[^\S \n\v\f\r\u2028\u2029\ufeff]/g,
  decoration: ([found]) => (found.startsWith(' ') ? SPACES : found === '\t' ? TAB : OTHER),
  boundary: /\S/,
});

class Marks implements PluginValue {
  decorations: DecorationSet;

  constructor(view: EditorView) {
    this.decorations = matcher.createDeco(view);
  }

  update(update: ViewUpdate): void {
    this.decorations = matcher.updateDeco(update, this.decorations);
  }
}

const theme = EditorView.theme({
  // Only backgrounds, so that nothing moves.
  '.cm-spaces': {
    background: 'radial-gradient(circle, var(--whitespace) 0.08em, transparent 0.1em) 0 0 / 1ch 100% repeat-x',
  },
  '.cm-tab': {
    background: 'linear-gradient(var(--whitespace), var(--whitespace)) 0.15em 50% / calc(100% - 0.4em) 1px no-repeat',
    position: 'relative',
  },
  '.cm-tab::after': {
    position: 'absolute',
    top: '50%',
    right: '0.25em',
    width: '0.35em',
    height: '0.35em',
    border: 'solid var(--whitespace)',
    borderWidth: '1px 1px 0 0',
    transform: 'translateY(-50%) rotate(45deg)',
    content: '""',
  },
  '.cm-other-space': { outline: '1px solid var(--problem)', outlineOffset: '-1px' },
  '.cm-specialChar': { color: 'var(--problem)' },
});

export const visibleWhitespace: Extension = [
  ViewPlugin.fromClass(Marks, { decorations: ({ decorations }) => decorations }),
  highlightSpecialChars(),
  theme,
];
