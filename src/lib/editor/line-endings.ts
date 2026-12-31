/**
 * Remembers how each line of a file ends. CodeMirror treats every line break as `\n`, so without
 * this a file with mixed line endings would be saved with only one kind.
 *
 * - A line you don't touch keeps its ending.
 * - A new line break gets the ending of the line it is added to.
 * - Undo and redo bring back the endings along with the text.
 */
import { invertedEffects } from '@codemirror/commands';
import {
  MapMode,
  RangeSet,
  RangeSetBuilder,
  RangeValue,
  StateEffect,
  StateField,
  type ChangeDesc,
  type EditorState,
  type Extension,
  type Range,
  type Text,
  type Transaction,
  type TransactionSpec,
} from '@codemirror/state';

const CHARACTERS = { lf: '\n', crlf: '\r\n', cr: '\r' } as const;
/** The same line breaks that CodeMirror splits on. */
const LINE_BREAK = /\r\n?|\n/g;

export type UniformEnding = keyof typeof CHARACTERS;
export type LineEnding = UniformEnding | 'mixed';

/** Sits right before a line break. It moves with the break, and goes when the break is deleted. */
class Mark extends RangeValue {
  override startSide = 1;
  override endSide = 1;
  override mapMode = MapMode.TrackAfter;
  override point = true;

  constructor(readonly ending: UniformEnding) {
    super();
  }
}
const MARKS = { lf: new Mark('lf'), crlf: new Mark('crlf'), cr: new Mark('cr') };

/** Only the breaks that differ from the usual one are marked, so most files need no marks at all. */
interface Endings {
  usual: UniformEnding;
  others: RangeSet<Mark>;
}

/** The text together with its line endings: all that is needed to write the file. */
export interface Contents {
  doc: Text;
  endings: Endings;
}

const uniform = (usual: UniformEnding): Endings => ({ usual, others: RangeSet.empty });

/** `detected` is what Rust found. Only a mixed file has to be read again here. */
export function readEndings(doc: string | Text, detected: LineEnding): Endings {
  if (detected !== 'mixed') return uniform(detected);
  const text = doc.toString();

  const endingOf = (characters: string): UniformEnding =>
    characters === '\n' ? 'lf' : characters === '\r' ? 'cr' : 'crlf';
  const count = { lf: 0, crlf: 0, cr: 0 };
  for (const [characters] of text.matchAll(LINE_BREAK)) count[endingOf(characters)]++;
  const usual = (['lf', 'crlf', 'cr'] as const).reduce((a, b) => (count[b] > count[a] ? b : a));

  const others = new RangeSetBuilder<Mark>();
  // In the editor every break is one character, so each CRLF moves the rest back by one.
  let removed = 0;
  for (const { 0: characters, index } of text.matchAll(LINE_BREAK)) {
    const ending = endingOf(characters);
    if (ending !== usual) others.add(index - removed, index - removed, MARKS[ending]);
    if (ending === 'crlf') removed++;
  }
  return { usual, others: others.finish() };
}

/** Replaces all endings. The positions are those after the transaction. */
export const setEndings = StateEffect.define<Endings>({
  map: ({ usual, others }, changes) => ({ usual, others: others.map(changes) }),
});

/** Says which of the line breaks that an undo or redo puts back are not the usual one. */
const restoreEndings = StateEffect.define<RangeSet<Mark>>({ map: (marks, changes) => marks.map(changes) });

const endingsField = StateField.define<Endings>({
  create: () => uniform('lf'),
  update(endings, transaction) {
    const restored: Range<Mark>[] = [];
    let isRestoring = false;
    for (const effect of transaction.effects) {
      if (effect.is(setEndings)) return effect.value;
      if (!effect.is(restoreEndings)) continue;
      isRestoring = true;
      for (const mark = effect.value.iter(); mark.value; mark.next()) restored.push(mark.value.range(mark.from));
    }
    if (!transaction.docChanged || (!endings.others.size && !restored.length)) return endings;
    const add = isRestoring ? restored : marksForNewBreaks(endings, transaction);
    return { ...endings, others: moveMarks(endings.others, transaction.changes).update({ add, sort: true }) };
  },
});

/** From here on, going through all marks once is faster than looking for each one in the changes. */
const MANY_CHANGES = 100;

/** Where the marks are after the changes. Those of deleted breaks are gone. */
function moveMarks(marks: RangeSet<Mark>, changes: ChangeDesc): RangeSet<Mark> {
  let count = 0;
  changes.iterChangedRanges(() => count++, true);
  if (count < MANY_CHANGES) return marks.map(changes);

  const moved = new RangeSetBuilder<Mark>();
  const mark = marks.iter();
  let shift = 0;
  const moveUntil = (end: number) => {
    for (; mark.value && mark.from < end; mark.next()) moved.add(mark.from + shift, mark.from + shift, mark.value);
  };
  changes.iterChangedRanges((from, to, _newFrom, newTo) => {
    moveUntil(from);
    while (mark.value && mark.from < to) mark.next();
    shift = newTo - to;
  }, true);
  moveUntil(Infinity);
  return moved.finish();
}

function marksForNewBreaks(endings: Endings, { changes, startState }: Transaction): Range<Mark>[] {
  const marks: Range<Mark>[] = [];
  changes.iterChanges((fromA, _toA, fromB, toB, inserted) => {
    if (inserted.lines === 1) return;
    const ending = endingOfLineAt(endings, startState.doc, fromA);
    if (ending === endings.usual) return;
    let at = fromB;
    for (const line of inserted.iterLines()) {
      at += line.length;
      if (at < toB) marks.push(MARKS[ending].range(at));
      at++;
    }
  }, true);
  return marks;
}

/** The last line has no ending, so it borrows the one above. */
function endingOfLineAt({ usual, others }: Endings, doc: Text, position: number): UniformEnding {
  const line = doc.lineAt(position);
  const lineBreak = line.to < doc.length ? line.to : line.from - 1;
  let ending = usual;
  if (lineBreak >= 0) others.between(lineBreak, lineBreak, (_from, _to, mark) => void (ending = mark.ending));
  return ending;
}

/** Runs for every change, and stores with it what undoing it needs. */
const rememberForUndo = invertedEffects.of(({ changes, docChanged, effects, startState }) => {
  const before = startState.field(endingsField);
  if (effects.some((effect) => effect.is(setEndings))) return [setEndings.of(before)];
  if (!docChanged || !before.others.size) return [];

  const marks: Range<Mark>[] = [];
  let removesBreaks = false;
  changes.iterChangedRanges((from, to) => {
    if (startState.doc.lineAt(from).to >= to) return;
    removesBreaks = true;
    before.others.between(from, to - 1, (at, _to, mark) => void marks.push(mark.range(at)));
  }, true);
  // Without marks this still matters: it says that every restored break is the usual one.
  return removesBreaks ? [restoreEndings.of(RangeSet.of(marks, true))] : [];
});

export function trackLineEndings(endings: Endings): Extension {
  return [endingsField.init(() => endings), rememberForUndo];
}

export function contents(state: EditorState): Contents {
  return { doc: state.doc, endings: state.field(endingsField) };
}

export function lineEnding({ doc, endings: { usual, others } }: Contents): LineEnding {
  if (!others.size) return usual;
  if (others.size < doc.lines - 1) return 'mixed';
  // Every break is marked. They may all be the same if the lines with the usual one were deleted.
  const mark = others.iter();
  const first = mark.value;
  for (; mark.value; mark.next()) if (mark.value !== first) return 'mixed';
  return first?.ending ?? usual;
}

/** True if both would be written to disk as the same text. */
export function sameContents(a: Contents, b: Contents): boolean {
  if (!a.doc.eq(b.doc)) return false;
  if (a.doc.lines === 1) return true;
  const ending = lineEnding(a);
  if (ending !== lineEnding(b)) return false;
  if (ending !== 'mixed') return true;
  return a.endings.usual === b.endings.usual && RangeSet.eq([a.endings.others], [b.endings.others]);
}

/** The text exactly as it goes into the file, in parts of any size. */
function* fileParts({ doc, endings: { usual, others } }: Contents): Generator<string> {
  const mark = others.iter();
  let at = 0;
  let lastBreak = '';
  for (const piece = doc.iter(); !piece.next().done; ) {
    if (!piece.lineBreak) {
      yield lastBreak + piece.value;
      lastBreak = '';
      at += piece.value.length;
      continue;
    }
    let ending = usual;
    if (mark.value && mark.from === at) {
      ending = mark.value.ending;
      mark.next();
    }
    // An edit can leave an LF right after a CR. Those would be read as one break, and an empty line
    // would be lost, so the CR becomes a CRLF.
    yield ending === 'lf' && lastBreak === '\r' ? '\r\n' : lastBreak;
    lastBreak = CHARACTERS[ending];
    at++;
  }
  yield lastBreak;
}

/** The text exactly as it goes into the file. */
export function fileText(contents: Contents): string {
  const { doc, endings } = contents;
  if (!endings.others.size) return doc.sliceString(0, doc.length, CHARACTERS[endings.usual]);
  return [...fileParts(contents)].join('');
}

/**
 * The same as `fileText` in pieces of about `size` characters, each made only when it is asked for.
 * There is always at least one. None ends in the middle of a character.
 */
export function* filePieces(contents: Contents, size: number): Generator<string> {
  let rest = '';
  for (const part of fileParts(contents)) {
    rest += part;
    while (rest.length > size) {
      const last = rest.charCodeAt(size - 1);
      const end = last >= 0xd800 && last < 0xdc00 ? size + 1 : size;
      yield rest.slice(0, end);
      rest = rest.slice(end);
    }
  }
  yield rest;
}

/** Gives every line the same ending. It is one step in the undo history. */
export function convertLineEndings(ending: UniformEnding): TransactionSpec {
  return { effects: setEndings.of(uniform(ending)) };
}
