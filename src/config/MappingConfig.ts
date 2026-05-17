import * as fs from 'fs';
import * as path from 'path';
import * as YAML from 'yaml';

export interface MethodMapping {
  args: string[];
  emit: string;
  dropArg?: string[];
}

export interface ClassKindRule {
  matchSuffix?: string;
  hasAnnotation?: string;
}

export interface MappingConfig {
  imports: { playwright: string };
  classKinds: Record<string, ClassKindRule>;
  selectors: Record<string, string>;
  methods: Record<string, MethodMapping>;
  assertions: Record<string, MethodMapping>;
  testngAssertions: Record<string, MethodMapping>;
  assertjChain: Record<string, string>;
  waitStrategy: Record<string, string>;
  types: Record<string, string>;
  strip: { prefixes: string[] };
  testFramework: {
    testAnnotation: string;
    beforeEach: string[];
    afterEach: string[];
    emit: { test: string; beforeEach: string; afterEach: string };
  };
}

export function loadMappingConfig(configPath?: string): MappingConfig {
  const resolved =
    configPath ?? path.resolve(__dirname, '..', '..', 'config', 'mappings.yaml');
  const raw = fs.readFileSync(resolved, 'utf8');
  return YAML.parse(raw) as MappingConfig;
}

/**
 * Render an `emit` template:
 *   {name}    → values[name]
 *   {{ / }}   → literal { / } (lets YAML embed JSON-like object literals)
 *   Unknown placeholders are left intact for easier debugging.
 */
export function renderTemplate(
  template: string,
  values: Record<string, string>,
): string {
  return template
    .replace(/\{\{/g, '\u0001')
    .replace(/\}\}/g, '\u0002')
    .replace(/\{(\w+)\}/g, (_, key) =>
      key in values ? values[key] : `{${key}}`,
    )
    .replace(/\u0001/g, '{')
    .replace(/\u0002/g, '}');
}
