import { JavaClass, JavaField, JavaFile, JavaMethod } from '../model/JavaModel';
import { MappingConfig, renderTemplate } from '../config/MappingConfig';

export type ClassKind =
  | 'basePage'
  | 'baseTest'
  | 'pageObject'
  | 'test'
  | 'unknown';

export interface TsClass {
  kind: ClassKind;
  name: string;
  source: string;
}

export interface TsFile {
  imports: string[];
  classes: TsClass[];
}

export function transform(file: JavaFile, cfg: MappingConfig): TsFile {
  const classes: TsClass[] = [];
  for (const c of file.classes) {
    const kind = classifyClass(c, cfg);
    if (kind === 'basePage' || kind === 'baseTest') {
      // BasePage dissolves into Locator/Page; BaseTest into Playwright fixtures.
      // We skip emitting them but keep the placeholder for visibility.
      classes.push({
        kind,
        name: c.name,
        source: `// ${c.name} is intentionally not emitted: replaced by Playwright built-ins.`,
      });
      continue;
    }
    classes.push({
      kind,
      name: c.name,
      source:
        kind === 'pageObject'
          ? emitPageObject(c, cfg)
          : kind === 'test'
            ? emitTestSpec(c, cfg)
            : `// TODO: classify ${c.name}`,
    });
  }
  return { imports: [cfg.imports.playwright], classes };
}

function classifyClass(cls: JavaClass, cfg: MappingConfig): ClassKind {
  for (const [kind, rule] of Object.entries(cfg.classKinds)) {
    if (rule.matchSuffix && cls.name.endsWith(rule.matchSuffix)) {
      return kind as ClassKind;
    }
    if (
      rule.hasAnnotation &&
      cls.methods.some((m) =>
        m.annotations.some((a) => a.name === rule.hasAnnotation),
      )
    ) {
      return kind as ClassKind;
    }
  }
  return 'unknown';
}

// ---------------------------------------------------------------------------
// Page Object emission
// ---------------------------------------------------------------------------

function emitPageObject(cls: JavaClass, cfg: MappingConfig): string {
  const byFields = cls.fields.filter((f) => f.type === 'By');
  const locators = byFields
    .map((f) => emitLocatorField(f, cfg))
    .filter(Boolean)
    .join('\n  ');

  const byFieldNames = new Set(byFields.map((f) => f.name));
  const ctx: TranslateCtx = { cfg, byFieldNames, isStatic: false };

  const methods = cls.methods
    .map((m) => emitMethod(m, ctx))
    .join('\n\n  ');

  const lines = [
    `export class ${cls.name} {`,
    `  constructor(private readonly page: Page) {}`,
  ];
  if (locators) lines.push('', `  ${locators}`);
  if (methods) lines.push('', `  ${methods}`);
  lines.push(`}`);
  return lines.join('\n');
}

function emitLocatorField(f: JavaField, cfg: MappingConfig): string {
  const init = f.initializer ?? '';
  const m = init.match(/^By\.(\w+)\s*\(\s*(.+?)\s*\)\s*$/s);
  if (!m) return `// TODO: cannot translate locator initializer for ${f.name}: ${init}`;
  const factory = `By.${m[1]}`;
  const tmpl = cfg.selectors[factory];
  if (!tmpl) return `// TODO: unsupported By.${m[1]} on ${f.name}`;
  const valueRaw = m[2];                                // raw expression incl. quotes
  const value = unquote(valueRaw).replace(/"/g, '\\"'); // JSON-safe inside double quotes
  const rendered = renderTemplate(tmpl, { value, value_raw: valueRaw });
  const visibility = f.modifiers.includes('private') ? 'private ' : '';
  return `${visibility}readonly ${f.name}: Locator = ${rendered};`;
}

// ---------------------------------------------------------------------------
// Test spec emission
// ---------------------------------------------------------------------------

function emitTestSpec(cls: JavaClass, cfg: MappingConfig): string {
  const ctx: TranslateCtx = { cfg, byFieldNames: new Set(), isStatic: true };

  const tests = cls.methods
    .filter((m) =>
      m.annotations.some((a) => a.name === cfg.testFramework.testAnnotation),
    )
    .map((m) => {
      const description =
        m.annotations.find((a) => a.name === 'Test')?.args.description?.replace(/^"|"$/g, '') ??
        humanize(m.name);
      const annotationLines = m.annotations
        .filter((a) => a.name !== 'Test')
        .map((a) => `    // ${a.raw}`)
        .join('\n');
      const body = translateBody(m.body, ctx);
      const wrappedBody = annotationLines ? `${annotationLines}\n    ${body}` : body;
      return renderTemplate(cfg.testFramework.emit.test, {
        name: description,
        body: wrappedBody,
      });
    })
    .join('\n\n  ');

  return `test.describe('${cls.name}', () => {\n  ${tests}\n});`;
}

// ---------------------------------------------------------------------------
// Method body translation
// ---------------------------------------------------------------------------

interface TranslateCtx {
  cfg: MappingConfig;
  byFieldNames: Set<string>;     // field names of type `By` (used to rewrite to `this.<name>`)
  isStatic: boolean;             // true inside test specs (no `this.`)
}

function emitMethod(m: JavaMethod, ctx: TranslateCtx): string {
  const params = m.parameters
    .map((p) => `${p.name}: ${ctx.cfg.types[p.type] ?? p.type}`)
    .join(', ');
  const ret = mapReturnType(m.returnType, ctx.cfg);
  return `async ${m.name}(${params}): ${ret} {\n    ${translateBody(m.body, ctx)}\n  }`;
}

function mapReturnType(t: string, cfg: MappingConfig): string {
  if (t === 'void') return 'Promise<void>';
  const mapped = cfg.types[t] ?? t;
  if (mapped.startsWith('Promise<')) return mapped;
  return `Promise<${mapped}>`;
}

function translateBody(body: string, ctx: TranslateCtx): string {
  const lines = splitStatements(body);
  const out: string[] = [];
  for (const raw of lines) {
    const stmt = raw.trim();
    if (!stmt) continue;
    if (shouldStrip(stmt, ctx.cfg)) {
      out.push(`// ${stmt};`);
      continue;
    }
    out.push(translateStatement(stmt, ctx) + ';');
  }
  return out.join('\n    ');
}

function shouldStrip(stmt: string, cfg: MappingConfig): boolean {
  return cfg.strip.prefixes.some((p) => stmt.startsWith(p));
}

function splitStatements(body: string): string[] {
  // Split on top-level semicolons. Keeps strings/braces balanced.
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '"' || ch === "'") {
      i = skipString(body, i);
      continue;
    }
    if (ch === '{' || ch === '(' || ch === '[') depth++;
    else if (ch === '}' || ch === ')' || ch === ']') depth--;
    else if (ch === ';' && depth === 0) {
      out.push(body.slice(start, i));
      start = i + 1;
    }
  }
  if (start < body.length) out.push(body.slice(start));
  return out;
}

function skipString(s: string, start: number): number {
  const q = s[start];
  for (let i = start + 1; i < s.length; i++) {
    if (s[i] === '\\') { i++; continue; }
    if (s[i] === q) return i;
  }
  return s.length - 1;
}

function translateStatement(stmt: string, ctx: TranslateCtx): string {
  // 1a. Variable declarations of well-known primitive/string types.
  const primDecl = stmt.match(/^(?:final\s+)?([\w<>,.\[\]]+)\s+(\w+)\s*=\s*(.+)$/s);
  if (primDecl) {
    const [, type, name, expr] = primDecl;
    if (KNOWN_DECL_TYPES.has(type) || ctx.cfg.types[type]) {
      return `const ${name} = ${translateExpr(expr, ctx)}`;
    }
    // 1b. Object declarations (`HomePage hp = new HomePage()`) — strip the type.
    if (/^[A-Z]\w*$/.test(type)) {
      return `const ${name} = ${translateExpr(expr, ctx)}`;
    }
  }

  // 2. Return statements
  if (stmt.startsWith('return ')) {
    return `return ${translateExpr(stmt.slice('return '.length), ctx)}`;
  }

  // 3. Otherwise treat as an expression statement.
  return translateExpr(stmt, ctx);
}

const KNOWN_DECL_TYPES = new Set([
  'String', 'int', 'long', 'double', 'boolean', 'var',
]);

function translateExpr(expr: string, ctx: TranslateCtx): string {
  let e = expr.trim();

  // 0a. Map.get("key")  →  obj["key"]   (TestNG dataprovider style).
  e = e.replace(/(\w+)\.get\(\s*("(?:[^"\\]|\\.)*")\s*\)/g, '$1[$2]');

  // 0b. Rewrite bare references to `By` fields → `this.<name>` (POM methods only).
  if (!ctx.isStatic && ctx.byFieldNames.size > 0) {
    e = rewriteBareFieldRefs(e, ctx.byFieldNames);
  }

  // 1. AssertJ chain.
  if (/^assertThat\s*\(/.test(e)) {
    const chain = expandAssertJChain(e, ctx);
    if (chain) return chain;
  }

  // 2. TestNG `Assert.foo(...)` static calls.
  for (const [name, rule] of Object.entries(ctx.cfg.testngAssertions)) {
    const handled = tryApplyMethodRule(e, name, rule, ctx);
    if (handled !== null) return handled;
  }

  // 3. BasePage wrapper / custom assertion methods (called bare or via `this.`).
  for (const [name, rule] of Object.entries({ ...ctx.cfg.methods, ...ctx.cfg.assertions })) {
    const handled =
      tryApplyMethodRule(e, name, rule, ctx) ??
      tryApplyMethodRule(e, `this.${name}`, rule, ctx);
    if (handled !== null) return handled;
  }

  // 4. `new XxxPage()` → `new XxxPage(this.page | page)`
  e = e.replace(/new\s+(\w+Page)\s*\(\s*\)/g, (_m, cls) => {
    return `new ${cls}(${ctx.isStatic ? 'page' : 'this.page'})`;
  });

  // 5. Method calls on local POM variables: `hp.foo(args)` → `await hp.foo(args)`
  e = autoAwaitPomCalls(e);

  return e;
}

/**
 * Rewrites bare identifiers referring to `By` fields with `this.<name>` so
 * `getText(textWarning, ...)` becomes `getText(this.textWarning, ...)`
 * before the method-rule pass replaces it with a Playwright call.
 */
function rewriteBareFieldRefs(expr: string, fieldNames: Set<string>): string {
  let out = '';
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (ch === '"' || ch === "'") {
      const end = skipString(expr, i);
      out += expr.slice(i, end + 1);
      i = end + 1;
      continue;
    }
    // Don't rewrite an identifier that follows a `.` (already qualified).
    if (/[A-Za-z_$]/.test(ch) && (i === 0 || expr[i - 1] !== '.')) {
      let j = i;
      while (j < expr.length && /[\w$]/.test(expr[j])) j++;
      const word = expr.slice(i, j);
      if (fieldNames.has(word)) {
        out += `this.${word}`;
      } else {
        out += word;
      }
      i = j;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function autoAwaitPomCalls(e: string): string {
  // Add `await` to obvious chained POM calls if not already present.
  if (/^await\b/.test(e)) return e;
  if (/^\w+\.\w+\s*\(/.test(e) && !/^(expect|test|console|Math|JSON)\b/.test(e)) {
    return `await ${e}`;
  }
  return e;
}

function tryApplyMethodRule(
  expr: string,
  name: string,
  rule: { args: string[]; emit: string; dropArg?: string[] },
  ctx: TranslateCtx,
): string | null {
  const escaped = name.replace(/\./g, '\\.');
  const re = new RegExp(`^${escaped}\\s*\\(([\\s\\S]*)\\)\\s*$`);
  const match = expr.match(re);
  if (!match) return null;
  const argList = splitArgs(match[1]);
  if (argList.length !== rule.args.length) return null;

  const values: Record<string, string> = {};
  rule.args.forEach((arg, i) => {
    let v = argList[i].trim();
    // Drop WaitStrategy.* tokens entirely.
    if (rule.dropArg?.includes(arg) && /^WaitStrategy\./.test(v)) v = '';
    values[arg] = v;
  });

  // Resolve {locatorOf:argName} placeholders.
  let template = rule.emit;
  template = template.replace(/\{locatorOf:(\w+)\}/g, (_m, argName) => {
    const v = values[argName] ?? '';
    return resolveLocator(v, ctx);
  });

  return renderTemplate(template, values);
}

function resolveLocator(byExpr: string, ctx: TranslateCtx): string {
  // If it's a known field name, rewrite to `this.<name>`.
  if (ctx.byFieldNames.has(byExpr)) return `this.${byExpr}`;
  // Already qualified? leave it.
  if (/^this\.\w+$/.test(byExpr)) return byExpr;
  // Inline `By.id("x")` style — translate via selectors map.
  const m = byExpr.match(/^By\.(\w+)\s*\(\s*(.+?)\s*\)\s*$/s);
  if (m) {
    const tmpl = ctx.cfg.selectors[`By.${m[1]}`];
    if (tmpl) {
      const valueRaw = m[2];
      const value = unquote(valueRaw).replace(/"/g, '\\"');
      return renderTemplate(tmpl, { value, value_raw: valueRaw });
    }
  }
  return byExpr;
}

function splitArgs(s: string): string[] {
  const trimmed = s.trim();
  if (!trimmed) return [];
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '"' || ch === "'") {
      i = skipString(trimmed, i);
      continue;
    }
    if (ch === '(' || ch === '{' || ch === '[') depth++;
    else if (ch === ')' || ch === '}' || ch === ']') depth--;
    else if (ch === ',' && depth === 0) {
      out.push(trimmed.slice(start, i));
      start = i + 1;
    }
  }
  out.push(trimmed.slice(start));
  return out;
}

function unquote(s: string): string {
  const t = s.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

// ---------------------------------------------------------------------------
// AssertJ chains
//
// Input:  assertThat(actualTitle).isNotNull().hasSizeGreaterThan(4).isEqualTo("My Store")
// Output: expect(actualTitle).not.toBeNull(); expect(actualTitle.length).toBeGreaterThan(4); expect(actualTitle).toBe("My Store")
// ---------------------------------------------------------------------------

function expandAssertJChain(expr: string, ctx: TranslateCtx): string | null {
  if (!expr.startsWith('assertThat')) return null;
  // 1. Find the (...) that follows assertThat.
  const open = expr.indexOf('(', 'assertThat'.length);
  if (open === -1) return null;
  const close = matchParen(expr, open);
  if (close === -1) return null;
  const subject = expr.slice(open + 1, close).trim();

  // 2. Walk chained `.foo(...)` calls.
  const stmts: string[] = [];
  let i = close + 1;
  while (i < expr.length) {
    while (i < expr.length && /\s/.test(expr[i])) i++;
    if (expr[i] !== '.') break;
    i++; // consume '.'
    let nameStart = i;
    while (i < expr.length && /\w/.test(expr[i])) i++;
    const op = expr.slice(nameStart, i);
    while (i < expr.length && /\s/.test(expr[i])) i++;
    if (expr[i] !== '(') break;
    const argOpen = i;
    const argClose = matchParen(expr, argOpen);
    if (argClose === -1) break;
    const arg = expr.slice(argOpen + 1, argClose).trim();
    i = argClose + 1;

    const tmpl = ctx.cfg.assertjChain[op];
    if (!tmpl) {
      stmts.push(`expect(${subject}).${op}(${arg}) /* TODO: AssertJ '${op}' has no mapping */`);
    } else {
      stmts.push(renderTemplate(tmpl, { subject, arg0: arg }));
    }
  }
  return stmts.length ? stmts.join(';\n    ') : null;
}

function matchParen(s: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < s.length; i++) {
    const c = s[i];
    if (c === '"' || c === "'") { i = skipString(s, i); continue; }
    if (c === '(') depth++;
    else if (c === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function humanize(name: string): string {
  return name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toLowerCase());
}
