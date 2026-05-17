import { TsFile } from '../transformer/Transformer';

/** Stitch the TsFile IR into a single TypeScript source string. */
export function emit(file: TsFile): string {
  return [
    file.imports.join('\n'),
    '',
    file.classes.map((c) => c.source).join('\n\n'),
    '',
  ].join('\n');
}
