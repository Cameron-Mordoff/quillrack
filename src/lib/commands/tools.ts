/** The commands that change the selected text in one step. What they do with it is in src/lib/tools. */
import type { Command } from '../../shared/commands';
import type { Reach, Tool, Use } from '../editor/use-tool';
import type { Workspace } from '../state/workspace.svelte';
import { lowerCase, titleCase, upperCase } from '../tools/letter-case';
import {
  joinLines,
  removeDuplicates,
  removeEmptyLines,
  reverseLines,
  sortLines,
  trimLineEnds,
} from '../tools/lines';

const counted = (count: number, one: string, more: string) =>
  `${count.toLocaleString('en')} ${count === 1 ? one : more}`;

const sorted = ({ spec, lines }: Use) =>
  spec ? `${counted(lines, 'line was', 'lines were')} sorted.` : 'The lines are in this order already.';

const caseChanged = ({ lines }: Use) => (lines ? '' : 'Put the cursor in a word, or select some text.');

/** `inText` is for commands that must not run while someone types into a field. */
export function toolCommands(workspace: Workspace, inText: (action: () => unknown) => Command['run']): Command[] {
  const run = (tool: Tool, say: (use: Use) => string, reach: Reach = 'lines') =>
    inText(() => void workspace.useTool(tool, reach, say));
  const changeCase = (change: (text: string) => string) => run((lines) => lines.map(change), caseChanged, 'words');

  return [
    { id: 'lines.sort', title: 'Sort Lines A to Z', run: run((lines) => sortLines(lines), sorted) },
    {
      id: 'lines.sortDescending',
      title: 'Sort Lines Z to A',
      run: run((lines) => sortLines(lines, { descending: true }), sorted),
    },
    {
      id: 'lines.sortByNumber',
      title: 'Sort Lines by Number',
      run: run((lines) => sortLines(lines, { byNumber: true }), sorted),
    },
    {
      id: 'lines.reverse',
      title: 'Reverse Order of Lines',
      run: run(reverseLines, ({ spec, lines }) =>
        spec ? `The order of ${counted(lines, 'line', 'lines')} was reversed.` : 'There is nothing to reverse.',
      ),
    },
    {
      id: 'lines.removeDuplicates',
      title: 'Remove Duplicate Lines',
      run: run(removeDuplicates, ({ removed }) =>
        removed ? `${counted(removed, 'duplicate line was', 'duplicate lines were')} removed.` : 'There are no duplicate lines.',
      ),
    },
    {
      id: 'lines.removeEmpty',
      title: 'Remove Empty Lines',
      run: run(removeEmptyLines, ({ removed }) =>
        removed ? `${counted(removed, 'empty line was', 'empty lines were')} removed.` : 'There are no empty lines.',
      ),
    },
    {
      id: 'lines.trim',
      title: 'Trim Spaces at Line Ends',
      run: run(trimLineEnds, ({ changed }) =>
        changed ? `Spaces were removed at the end of ${counted(changed, 'line', 'lines')}.` : 'No line ends with a space.',
      ),
    },
    {
      id: 'lines.join',
      title: 'Join Lines',
      key: 'Mod-j',
      run: run(joinLines, ({ spec }) => (spec ? '' : 'There is no line below to join.'), 'linesToJoin'),
    },
    {
      id: 'lines.indentWithSpaces',
      title: 'Convert Indentation to Spaces',
      run: inText(() => void workspace.convertIndent('spaces')),
    },
    {
      id: 'lines.indentWithTabs',
      title: 'Convert Indentation to Tabs',
      run: inText(() => void workspace.convertIndent('tabs')),
    },

    { id: 'case.upper', title: 'Upper Case', run: changeCase(upperCase) },
    { id: 'case.lower', title: 'Lower Case', run: changeCase(lowerCase) },
    { id: 'case.title', title: 'Title Case', run: changeCase(titleCase) },
  ];
}
