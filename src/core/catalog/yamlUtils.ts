/**
 * Safe, zero-dependency YAML serialization and parsing utility
 * Tailored for Digital Rack Cabin Studio custom hardware specifications
 * and NetBox devicetype-library YAML imports.
 * Enforces strict prototype pollution guards (__proto__, constructor, prototype).
 */

const POLLUTED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const BLOCK_SCALAR_RE = /^([|>])([+-])?(\d+)?$/;

export function assertNoYamlPollution(key: string): void {
  if (POLLUTED_KEYS.has(key)) {
    throw new Error(`Prototype pollution attempt detected via prohibited YAML key: "${key}"`);
  }
}

/**
 * Escapes YAML scalar string value if needed.
 */
function formatYamlScalar(val: unknown): string {
  if (val === null || val === undefined) return 'null';
  if (typeof val === 'boolean') return val ? 'true' : 'false';
  if (typeof val === 'number') return String(val);

  const str = String(val);
  if (str === '') return '""';

  // If string contains newlines, colons, hashes, brackets or quotes, quote it safely
  if (
    /[\n:#\[\]{},'"&*!|>]/.test(str) ||
    str.trim() !== str ||
    str === 'true' ||
    str === 'false' ||
    str === 'null' ||
    str === '~'
  ) {
    return JSON.stringify(str);
  }

  return str;
}

/**
 * Recursively stringifies an object or array into formatted YAML.
 */
export function safeYamlStringify(data: unknown, indent = 0): string {
  const pad = '  '.repeat(indent);

  if (data === null || data === undefined) {
    return `${pad}null`;
  }

  if (typeof data !== 'object') {
    return `${pad}${formatYamlScalar(data)}`;
  }

  if (Array.isArray(data)) {
    if (data.length === 0) return `${pad}[]`;
    const lines: string[] = [];
    for (const item of data) {
      if (typeof item === 'object' && item !== null) {
        const itemStr = safeYamlStringify(item, indent + 1).trimStart();
        lines.push(`${pad}- ${itemStr}`);
      } else {
        lines.push(`${pad}- ${formatYamlScalar(item)}`);
      }
    }
    return lines.join('\n');
  }

  const obj = data as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length === 0) return `${pad}{}`;

  const lines: string[] = [];
  for (const key of keys) {
    assertNoYamlPollution(key);
    const val = obj[key];

    if (val === undefined) continue;

    if (typeof val === 'object' && val !== null) {
      if (Array.isArray(val)) {
        if (val.length === 0) {
          lines.push(`${pad}${key}: []`);
        } else {
          lines.push(`${pad}${key}:\n${safeYamlStringify(val, indent + 1)}`);
        }
      } else {
        const subKeys = Object.keys(val as object);
        if (subKeys.length === 0) {
          lines.push(`${pad}${key}: {}`);
        } else {
          lines.push(`${pad}${key}:\n${safeYamlStringify(val, indent + 1)}`);
        }
      }
    } else {
      lines.push(`${pad}${key}: ${formatYamlScalar(val)}`);
    }
  }

  return lines.join('\n');
}

interface ParsedLine {
  indent: number;
  lineNum: number;
  raw: string;
  isListItem: boolean;
  content: string;
}

/**
 * Strips trailing YAML comments outside single/double quotes.
 * In YAML, `#` starts a comment only at index 0 or when preceded by whitespace.
 */
function stripInlineComment(line: string): string {
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\' && inDouble) {
      i++; // skip escaped character inside double quotes
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (ch === "'" && !inDouble) {
      // Handle YAML '' escape inside single quotes
      if (inSingle && line[i + 1] === "'") {
        i++;
        continue;
      }
      inSingle = !inSingle;
    } else if (ch === '#' && !inSingle && !inDouble) {
      if (i === 0 || line[i - 1] === ' ' || line[i - 1] === '\t') {
        return line.slice(0, i);
      }
    }
  }

  return line;
}

/**
 * Finds the index of the key/value separator colon (`:`) outside quotes.
 * Per YAML spec, a mapping colon must be followed by whitespace or EOL.
 */
function findKeyValueColon(content: string): number {
  let inSingle = false;
  let inDouble = false;
  let bracketDepth = 0;
  let braceDepth = 0;

  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (ch === '\\' && inDouble) {
      i++;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (ch === "'" && !inDouble) {
      if (inSingle && content[i + 1] === "'") {
        i++;
        continue;
      }
      inSingle = !inSingle;
    } else if (!inSingle && !inDouble) {
      if (ch === '[') bracketDepth++;
      else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
      else if (ch === '{') braceDepth++;
      else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
      else if (ch === ':' && bracketDepth === 0 && braceDepth === 0) {
        const next = content[i + 1];
        if (next === undefined || next === ' ' || next === '\t') {
          return i;
        }
      }
    }
  }

  return -1;
}

/**
 * Unquotes a mapping key if wrapped in single or double quotes.
 */
function parseKey(rawKey: string, lineNum: number): string {
  const trimmed = rawKey.trim();
  if (trimmed.length === 0) {
    throw new Error(`Invalid YAML syntax at line ${lineNum}: empty mapping key`);
  }

  let key = trimmed;
  if (trimmed.startsWith('"')) {
    if (!trimmed.endsWith('"') || trimmed.length < 2) {
      throw new Error(`Invalid YAML syntax at line ${lineNum}: unterminated double-quoted key`);
    }
    key = JSON.parse(trimmed) as string;
  } else if (trimmed.startsWith("'")) {
    if (!trimmed.endsWith("'") || trimmed.length < 2) {
      throw new Error(`Invalid YAML syntax at line ${lineNum}: unterminated single-quoted key`);
    }
    key = trimmed.slice(1, -1).replace(/''/g, "'");
  }

  if (key.length === 0) {
    throw new Error(`Invalid YAML syntax at line ${lineNum}: empty mapping key`);
  }

  assertNoYamlPollution(key);
  return key;
}

/**
 * Splits a flow collection body by top-level commas, respecting quotes and nesting.
 */
function splitFlowItems(body: string, lineNum: number): string[] {
  const items: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let depth = 0;

  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (ch === '\\' && inDouble) {
      current += ch + (body[i + 1] ?? '');
      i++;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      current += ch;
    } else if (ch === "'" && !inDouble) {
      if (inSingle && body[i + 1] === "'") {
        current += "''";
        i++;
        continue;
      }
      inSingle = !inSingle;
      current += ch;
    } else if (!inSingle && !inDouble) {
      if (ch === '[' || ch === '{') {
        depth++;
        current += ch;
      } else if (ch === ']' || ch === '}') {
        depth--;
        if (depth < 0) {
          throw new Error(`Invalid YAML flow collection at line ${lineNum}: unexpected "${ch}"`);
        }
        current += ch;
      } else if (ch === ',' && depth === 0) {
        items.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    } else {
      current += ch;
    }
  }

  if (inSingle || inDouble || depth !== 0) {
    throw new Error(`Invalid YAML flow collection at line ${lineNum}: unterminated structure`);
  }

  const tail = current.trim();
  if (tail.length > 0) {
    items.push(tail);
  }
  return items;
}

/**
 * Parses scalar string token (or inline flow array/object) into boolean, number, null, array, object, or string.
 */
function parseScalar(token: string, lineNum = 0): unknown {
  const trimmed = token.trim();
  if (trimmed === 'null' || trimmed === '~' || trimmed === '') return null;
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;

  // Flow array [...]
  if (trimmed.startsWith('[')) {
    if (!trimmed.endsWith(']')) {
      throw new Error(`Invalid YAML syntax at line ${lineNum}: unterminated flow sequence "["`);
    }
    const inner = trimmed.slice(1, -1).trim();
    if (inner === '') return [];
    return splitFlowItems(inner, lineNum).map(item => parseScalar(item, lineNum));
  }

  // Flow object {...}
  if (trimmed.startsWith('{')) {
    if (!trimmed.endsWith('}')) {
      throw new Error(`Invalid YAML syntax at line ${lineNum}: unterminated flow mapping "{"`);
    }
    const inner = trimmed.slice(1, -1).trim();
    if (inner === '') return {};
    const out: Record<string, unknown> = {};
    for (const pair of splitFlowItems(inner, lineNum)) {
      const colonIdx = findKeyValueColon(pair);
      if (colonIdx === -1) {
        throw new Error(`Invalid YAML flow mapping entry at line ${lineNum}: "${pair}"`);
      }
      const k = parseKey(pair.slice(0, colonIdx), lineNum);
      const v = pair.slice(colonIdx + 1).trim();
      out[k] = parseScalar(v, lineNum);
    }
    return out;
  }

  // Double-quoted string check
  if (trimmed.startsWith('"')) {
    if (!trimmed.endsWith('"') || trimmed.length < 2) {
      throw new Error(`Invalid YAML syntax at line ${lineNum}: unterminated double-quoted string`);
    }
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed.slice(1, -1);
    }
  }

  // Single-quoted string check
  if (trimmed.startsWith("'")) {
    if (!trimmed.endsWith("'") || trimmed.length < 2) {
      throw new Error(`Invalid YAML syntax at line ${lineNum}: unterminated single-quoted string`);
    }
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }

  // Number check
  if (/^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (!Number.isNaN(num)) return num;
  }

  return trimmed;
}

/**
 * Collects a YAML block scalar (`|` or `>`) directly from raw lines.
 */
function consumeBlockScalar(
  rawLines: string[],
  startRawIdx: number,
  parentIndent: number,
  indicator: string
): { value: string; nextRawIdx: number } {
  const match = indicator.match(BLOCK_SCALAR_RE);
  const style = match?.[1] ?? '|';
  const chomp = match?.[2] ?? '';

  const collected: { indent: number; text: string; blank: boolean }[] = [];
  let blockIndent: number | null = null;
  let i = startRawIdx;

  while (i < rawLines.length) {
    const raw = rawLines[i] ?? '';
    if (raw.trim().length === 0) {
      collected.push({ indent: 0, text: '', blank: true });
      i++;
      continue;
    }

    const indentMatch = raw.match(/^[ ]*/);
    const lineIndent = indentMatch ? indentMatch[0].length : 0;
    if (lineIndent <= parentIndent) {
      break;
    }

    if (blockIndent === null) {
      blockIndent = lineIndent;
    }

    const sliced = raw.length >= blockIndent ? raw.slice(blockIndent) : raw.trimStart();
    collected.push({ indent: lineIndent, text: sliced, blank: false });
    i++;
  }

  // Trim trailing blank lines unless keep chomp '+'
  let trailingBlanks = 0;
  while (collected.length > 0 && collected[collected.length - 1]?.blank) {
    collected.pop();
    trailingBlanks++;
  }

  let value: string;
  if (style === '>') {
    // Folded scalar: join consecutive non-blank lines with spaces, preserve blank line breaks
    const paragraphs: string[] = [];
    let current = '';
    for (const entry of collected) {
      if (entry.blank) {
        if (current) {
          paragraphs.push(current);
          current = '';
        }
        paragraphs.push('');
      } else {
        current = current ? `${current} ${entry.text}` : entry.text;
      }
    }
    if (current) paragraphs.push(current);
    value = paragraphs.join('\n');
  } else {
    value = collected.map(entry => entry.text).join('\n');
  }

  if (chomp === '+') {
    value += '\n'.repeat(trailingBlanks + 1);
  } else if (chomp === '') {
    if (value.length > 0) value += '\n';
  }
  // chomp === '-' strips trailing newlines

  return { value, nextRawIdx: i };
}

/**
 * Safe, zero-dependency YAML parser.
 * Supports key-value mappings, indented and unindented sequences (-), nested hierarchies,
 * inline flow collections ([] / {}), and multiline block scalars (| / >).
 */
export function safeYamlParse(yamlStr: string): unknown {
  if (!yamlStr || typeof yamlStr !== 'string') return null;

  const rawLines = yamlStr.split(/\r?\n/);
  const parsedLines: ParsedLine[] = [];
  const blockScalarsByLine = new Map<number, string>();

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i] ?? '';
    const stripped = stripInlineComment(raw);
    const trimmed = stripped.trim();

    if (trimmed.length === 0) continue;
    if (trimmed === '---' || trimmed === '...') continue;

    const indentMatch = stripped.match(/^[ \t]*/);
    const indent = indentMatch ? indentMatch[0].length : 0;
    const isListItem = trimmed === '-' || trimmed.startsWith('- ');
    const content = isListItem ? trimmed.slice(1).trim() : trimmed;
    const lineNum = i + 1;

    // Check for block scalar value (`key: |`, `key: >-`, `- key: |`)
    const colonIdx = findKeyValueColon(content);
    if (colonIdx !== -1) {
      const valuePart = content.slice(colonIdx + 1).trim();
      if (BLOCK_SCALAR_RE.test(valuePart)) {
        const effectiveIndent = isListItem ? indent + 2 : indent;
        const { value, nextRawIdx } = consumeBlockScalar(rawLines, i + 1, effectiveIndent, valuePart);
        blockScalarsByLine.set(lineNum, value);
        parsedLines.push({
          indent,
          lineNum,
          raw,
          isListItem,
          content
        });
        i = nextRawIdx - 1;
        continue;
      }
    }

    parsedLines.push({
      indent,
      lineNum,
      raw,
      isListItem,
      content
    });
  }

  if (parsedLines.length === 0) return null;

  let lineIdx = 0;

  function parseNestedValue(parentIndent: number): unknown {
    const next = parsedLines[lineIdx];
    if (!next) return null;
    if (next.indent > parentIndent) {
      return parseBlock(next.indent);
    }
    // Support YAML style where sequence items sit at the same indent as the mapping key
    if (next.indent === parentIndent && next.isListItem) {
      return parseBlock(next.indent);
    }
    return null;
  }

  function resolveValue(valuePart: string, lineNum: number, parentIndent: number): unknown {
    if (blockScalarsByLine.has(lineNum)) {
      return blockScalarsByLine.get(lineNum) ?? '';
    }
    if (valuePart === '') {
      return parseNestedValue(parentIndent);
    }
    return parseScalar(valuePart, lineNum);
  }

  function parseBlock(currentIndent: number): unknown {
    if (lineIdx >= parsedLines.length) return null;

    const first = parsedLines[lineIdx];
    if (!first || first.indent < currentIndent) return null;

    if (first.isListItem) {
      const arr: unknown[] = [];
      while (lineIdx < parsedLines.length) {
        const line = parsedLines[lineIdx];
        if (!line || line.indent < currentIndent) break;
        if (!line.isListItem && line.indent === currentIndent) break;
        if (line.indent > currentIndent) break;

        lineIdx++;

        if (line.content === '') {
          const next = parsedLines[lineIdx];
          if (next && next.indent > line.indent) {
            arr.push(parseBlock(next.indent));
          } else {
            arr.push(null);
          }
          continue;
        }

        const colonIdx = findKeyValueColon(line.content);
        if (colonIdx !== -1) {
          const k = parseKey(line.content.slice(0, colonIdx), line.lineNum);
          const vPart = line.content.slice(colonIdx + 1).trim();

          const itemObj: Record<string, unknown> = {};
          itemObj[k] = resolveValue(vPart, line.lineNum, line.indent + 1);

          // Parse any additional properties at deeper indentation belonging to this object
          while (lineIdx < parsedLines.length) {
            const nextL = parsedLines[lineIdx];
            if (!nextL || nextL.indent <= line.indent || nextL.isListItem) break;
            lineIdx++;
            const subColon = findKeyValueColon(nextL.content);
            if (subColon === -1) {
              throw new Error(
                `Invalid YAML syntax at line ${nextL.lineNum}: expected "key: value" inside mapping`
              );
            }
            const subK = parseKey(nextL.content.slice(0, subColon), nextL.lineNum);
            const subV = nextL.content.slice(subColon + 1).trim();
            itemObj[subK] = resolveValue(subV, nextL.lineNum, nextL.indent);
          }

          arr.push(itemObj);
        } else {
          arr.push(parseScalar(line.content, line.lineNum));
        }
      }
      return arr;
    }

    const obj: Record<string, unknown> = {};
    while (lineIdx < parsedLines.length) {
      const line = parsedLines[lineIdx];
      if (!line || line.indent < currentIndent) break;
      if (line.isListItem) break;

      lineIdx++;

      const colonIdx = findKeyValueColon(line.content);
      if (colonIdx === -1) {
        throw new Error(
          `Invalid YAML syntax at line ${line.lineNum}: expected "key: value" mapping entry`
        );
      }

      const key = parseKey(line.content.slice(0, colonIdx), line.lineNum);
      const valuePart = line.content.slice(colonIdx + 1).trim();
      obj[key] = resolveValue(valuePart, line.lineNum, line.indent);
    }
    return obj;
  }

  return parseBlock(parsedLines[0]!.indent);
}

export const safeParseYaml = safeYamlParse;
export const safeStringifyYaml = safeYamlStringify;
