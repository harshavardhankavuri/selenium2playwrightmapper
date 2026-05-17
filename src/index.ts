// Programmatic API. Useful for tests, IDE plugins, or batch converters.
export { loadMappingConfig, renderTemplate } from './config/MappingConfig';
export { parseJavaSource } from './parser/JavaSourceParser';
export { transform } from './transformer/Transformer';
export { emit } from './emitter/TsEmitter';
export type { MappingConfig } from './config/MappingConfig';
export type { JavaFile, JavaClass, JavaMethod } from './model/JavaModel';
export type { TsFile, TsClass, ClassKind } from './transformer/Transformer';
