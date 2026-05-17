import {
  JavaAnnotation,
  JavaClass,
  JavaField,
  JavaFile,
  JavaMethod,
  JavaParameter,
} from '../model/JavaModel';

/**
 * Lightweight Java parser. Not a full grammar — handles the patterns used by
 * Selenium POMs and TestNG tests in the target codebase:
 *   - package & imports
 *   - one or more top-level classes (with optional `extends`)
 *   - field declarations with optional annotations and an initializer
 *   - method declarations with annotations, params, and a balanced body
 *
 * The parser is statement-based and string/brace-aware, so XPath strings,
 * generics, and embedded quotes don't trip it up.
 *
 * TODO: replace with `java-parser` based CST walker once the rest of the
 * pipeline is settled. The IR contract above is the boundary.
 */
export function parseJavaSource(source: string): JavaFile {
  const stripped = stripComments(source);

  const packageName = stripped.match(/package\s+([\w.]+)\s*;/)?.[1];
  const imports = [...stripped.matchAll(/import\s+(?:static\s+)?([\w.*]+)\s*;/g)].map(
    (m) => m[1],
  );

  const classes: JavaClass[] = [];
  const classRegex =
    /((?:@\w+(?:\([^)]*\))?\s*)*)((?:public|final|abstract|private|protected|static|\s)+)?class\s+(\w+)(?:\s+extends\s+([\w<>.]+))?(?:\s+implements\s+[\w<>.,\s]+)?\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = classRegex.exec(stripped))) {
    const [full, annotationsBlob, modifiersBlob, name, superClass] = m;
    const bodyStart = m.index + full.length - 1; // points at the opening `{`
    const bodyEnd = findMatchingBrace(stripped, bodyStart);
    const classBody = stripped.slice(bodyStart + 1, bodyEnd);
    const { fields, methods } = parseClassBody(classBody, name);
    classes.push({
      name,
      superClass,
      modifiers: tokenize(modifiersBlob ?? ''),
      annotations: parseAnnotations(annotationsBlob),
      fields,
      methods,
    });
    classRegex.lastIndex = bodyEnd + 1;
  }

  return { packageName, imports, classes };
}

// ---------------------------------------------------------------------------
// shared utilities
// ---------------------------------------------------------------------------

function stripComments(src: string): string {
  // Replace block comments and line comments without touching strings.
  let out = '';
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '"' || ch === "'") {
      const end = skipString(src, i);
      out += src.slice(i, end + 1);
      i = end + 1;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end === -1 ? src.length : end + 2;
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      const end = src.indexOf('\n', i);
      i = end === -1 ? src.length : end;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function tokenize(blob: string): string[] {
  return blob.trim().split(/\s+/).filter(Boolean);
}

export function findMatchingBrace(s: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"' || ch === "'") {
      i = skipString(s, i);
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return s.length - 1;
}

export function skipString(s: string, start: number): number {
  const quote = s[start];
  for (let i = start + 1; i < s.length; i++) {
    if (s[i] === '\\') { i++; continue; }
    if (s[i] === quote) return i;
  }
  return s.length - 1;
}

function parseAnnotations(blob: string | undefined): JavaAnnotation[] {
  if (!blob) return [];
  const out: JavaAnnotation[] = [];
  // Allow nested parens by walking instead of using a single regex.
  let i = 0;
  while (i < blob.length) {
    if (blob[i] !== '@') { i++; continue; }
    let j = i + 1;
    while (j < blob.length && /[\w.]/.test(blob[j])) j++;
    const name = blob.slice(i + 1, j);
    let argsRaw = '';
    if (blob[j] === '(') {
      const end = findMatchingParen(blob, j);
      argsRaw = blob.slice(j + 1, end);
      j = end + 1;
    }
    out.push({ name, args: parseAnnotationArgs(argsRaw), raw: blob.slice(i, j).trim() });
    i = j;
  }
  return out;
}

function findMatchingParen(s: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"' || ch === "'") { i = skipString(s, i); continue; }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return s.length - 1;
}

function parseAnnotationArgs(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!s.trim()) return out;
  const parts = splitTopLevel(s, ',');
  parts.forEach((part, i) => {
    const eq = indexOfTopLevel(part, '=');
    if (eq === -1) {
      out[`_${i}`] = part.trim();
    } else {
      out[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
    }
  });
  return out;
}

export function splitTopLevel(s: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"' || ch === "'") { i = skipString(s, i); continue; }
    if ('({[<'.includes(ch)) depth++;
    else if (')}]>'.includes(ch)) depth--;
    else if (ch === sep && depth === 0) {
      out.push(s.slice(start, i));
      start = i + 1;
    }
  }
  out.push(s.slice(start));
  return out;
}

function indexOfTopLevel(s: string, ch: string): number {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"' || c === "'") { i = skipString(s, i); continue; }
    // Match BEFORE updating depth so the search character itself can be
    // a bracket (e.g. finding the opening `(` of a method signature).
    if (c === ch && depth === 0) return i;
    if ('({[<'.includes(c)) depth++;
    else if (')}]>'.includes(c)) depth--;
  }
  return -1;
}

// ---------------------------------------------------------------------------
// class body splitter
// ---------------------------------------------------------------------------

interface ClassMembers {
  fields: JavaField[];
  methods: JavaMethod[];
}

/**
 * Walks the class body once, dispatching each top-level construct to either
 * a field or method handler. This is the robust replacement for the old
 * regex-only approach.
 */
function parseClassBody(body: string, className: string): ClassMembers {
  const fields: JavaField[] = [];
  const methods: JavaMethod[] = [];

  let i = 0;
  while (i < body.length) {
    // skip whitespace
    while (i < body.length && /\s/.test(body[i])) i++;
    if (i >= body.length) break;

    // Capture leading annotations.
    const annoStart = i;
    while (i < body.length) {
      while (i < body.length && /\s/.test(body[i])) i++;
      if (body[i] !== '@') break;
      // skip annotation including its (...) if present
      let j = i + 1;
      while (j < body.length && /[\w.]/.test(body[j])) j++;
      if (body[j] === '(') j = findMatchingParen(body, j) + 1;
      i = j;
    }
    const annotationsBlob = body.slice(annoStart, i);

    // Collect everything up to the next `;` (field) or `{` (method) at depth 0.
    let j = i;
    let depth = 0;
    let kind: 'field' | 'method' | 'unknown' = 'unknown';
    while (j < body.length) {
      const ch = body[j];
      if (ch === '"' || ch === "'") { j = skipString(body, j) + 1; continue; }
      // Check for terminators at depth 0 BEFORE counting braces, otherwise
      // an opening `{` at depth 0 (the start of a method body) gets eaten.
      if (depth === 0 && ch === ';') { kind = 'field'; break; }
      if (depth === 0 && ch === '{') { kind = 'method'; break; }
      if ('({['.includes(ch)) depth++;
      else if (')}]'.includes(ch)) depth--;
      j++;
    }
    if (kind === 'unknown') break;

    const header = body.slice(i, j).trim();

    if (kind === 'field') {
      const field = parseFieldDecl(header, annotationsBlob);
      if (field) fields.push(field);
      i = j + 1;
    } else {
      const closeIdx = findMatchingBrace(body, j);
      const methodBody = body.slice(j + 1, closeIdx);
      const method = parseMethodDecl(header, methodBody, annotationsBlob, className);
      if (method) methods.push(method);
      i = closeIdx + 1;
    }
  }

  return { fields, methods };
}

// ---------------------------------------------------------------------------
// field & method declaration parsers
// ---------------------------------------------------------------------------

const MODIFIERS = new Set([
  'public', 'private', 'protected', 'static', 'final', 'abstract',
  'synchronized', 'volatile', 'transient', 'default', 'native',
]);

function parseFieldDecl(header: string, annotationsBlob: string): JavaField | null {
  // header looks like: `public final By textBoxSearch = By.id("x")`
  //                or: `private final String name`
  const eq = indexOfTopLevel(header, '=');
  const decl = (eq === -1 ? header : header.slice(0, eq)).trim();
  const initializer = eq === -1 ? undefined : header.slice(eq + 1).trim();

  const tokens = decl.split(/\s+/);
  const modifiers: string[] = [];
  while (tokens.length && MODIFIERS.has(tokens[0])) modifiers.push(tokens.shift()!);
  if (tokens.length < 2) return null;
  const name = tokens.pop()!;
  const type = tokens.join(' ');
  if (!type || !name) return null;
  return {
    name,
    type,
    modifiers,
    annotations: parseAnnotations(annotationsBlob),
    initializer,
  };
}

function parseMethodDecl(
  header: string,
  methodBody: string,
  annotationsBlob: string,
  className: string,
): JavaMethod | null {
  // header looks like: `public HomePage enterSearch(String searchKey) throws X`
  const parenStart = indexOfTopLevel(header, '(');
  if (parenStart === -1) return null;
  const parenEnd = findMatchingParen(header, parenStart);
  const params = header.slice(parenStart + 1, parenEnd);
  const sigLeft = header.slice(0, parenStart).trim();

  const tokens = sigLeft.split(/\s+/);
  const modifiers: string[] = [];
  while (tokens.length && MODIFIERS.has(tokens[0])) modifiers.push(tokens.shift()!);
  if (tokens.length === 0) return null;
  const name = tokens.pop()!;
  const returnType = tokens.join(' ');
  if (name === className) return null; // skip constructors

  return {
    name,
    returnType,
    parameters: parseParams(params),
    modifiers,
    annotations: parseAnnotations(annotationsBlob),
    body: methodBody.trim(),
  };
}

function parseParams(s: string): JavaParameter[] {
  const trimmed = s.trim();
  if (!trimmed) return [];
  return splitTopLevel(trimmed, ',').map((part) => {
    const tokens = part.trim().split(/\s+/).filter((t) => t !== 'final');
    const name = tokens.pop()!;
    const type = tokens.join(' ');
    return { name, type };
  });
}
