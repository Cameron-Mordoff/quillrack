import { defaultHighlightStyle, HighlightStyle } from '@codemirror/language';
import { tags } from '@lezer/highlight';

/** CodeMirror's default colors are made for a light background. These replace them on a dark one. */
export const DARK: Record<string, string> = {
  '#404740': '#a9b0b8',
  '#708': '#cf9bf5',
  '#219': '#8ab8f8',
  '#164': '#7ecb9c',
  '#a11': '#eaa08f',
  '#e40': '#ffb074',
  '#00f': '#9cc4ff',
  '#30a': '#bbaaff',
  '#085': '#6fd3b5',
  '#167': '#72c5d8',
  '#256': '#93bcdc',
  '#00c': '#9cc4ff',
  '#940': '#cfa870',
  '#f00': '#ff8a80',
};

/** What the default style leaves black: keys in JSON, attributes in XML, options and usual commands in scripts. */
const MORE = [
  { tag: tags.propertyName, color: '#00c' },
  { tag: tags.standard(tags.variableName), color: '#256' },
];

/** The default style, with colors that follow the system's light or dark mode. */
export const highlightStyle = HighlightStyle.define(
  [...defaultHighlightStyle.specs, ...MORE].map(({ color, ...spec }) => ({
    ...spec,
    ...(typeof color === 'string' && { color: `light-dark(${color}, ${DARK[color] ?? 'inherit'})` }),
  })),
);
