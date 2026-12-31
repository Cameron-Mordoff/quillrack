/**
 * Finds the parts of a JSON text, so that one value can be changed while everything else stays as the
 * user wrote it. The text has to be valid.
 */
export interface JsonValue {
  from: number;
  to: number;
  /** Only for objects. */
  members?: JsonMember[];
}

export interface JsonMember {
  key: string;
  /** Where the key starts. */
  from: number;
  value: JsonValue;
}

const TOKEN = /"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s"{}[\],:]+/g;

export function parseJson(text: string): JsonValue {
  const tokens = text.matchAll(TOKEN);
  const next = () => {
    const { value } = tokens.next();
    if (!value) throw new Error('The text is not valid JSON');
    return { text: value[0], from: value.index, to: value.index + value[0].length };
  };
  const read = (start = next()): JsonValue => {
    if (start.text === '{') {
      const members: JsonMember[] = [];
      let token = next();
      while (token.text !== '}') {
        if (token.text === ',') token = next();
        next(); // The colon.
        members.push({ key: JSON.parse(token.text) as string, from: token.from, value: read() });
        token = next();
      }
      return { from: start.from, to: token.to, members };
    }
    if (start.text === '[') {
      let token = next();
      while (token.text !== ']') {
        if (token.text !== ',') read(token);
        token = next();
      }
      return { from: start.from, to: token.to };
    }
    return { from: start.from, to: start.to };
  };
  return read();
}

/** Counted from 1. */
export const lineAt = (text: string, position: number) => text.slice(0, position).split(/\r\n?|\n/).length;

/** Changes or adds one member of the outermost object. */
export function withMember(text: string, key: string, value: unknown): string {
  const { from, to, members = [] } = parseJson(text);
  // The last one counts if there are several, as in JSON.parse.
  const old = members.findLast((member) => member.key === key)?.value;
  const written = JSON.stringify(value, null, 2).replaceAll('\n', '\n  ');
  if (old) return text.slice(0, old.from) + written + text.slice(old.to);

  const last = members.at(-1);
  const member = `${JSON.stringify(key)}: ${written}`;
  if (!last) return `${text.slice(0, from)}{\n  ${member}\n}${text.slice(to)}`;
  // On a line of its own if the last one is, with the same indentation.
  const space = /\s*$/.exec(text.slice(0, last.from))?.[0] || ' ';
  return `${text.slice(0, last.value.to)},${space}${member}${text.slice(last.value.to)}`;
}
