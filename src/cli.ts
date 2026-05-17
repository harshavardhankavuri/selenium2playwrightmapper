#!/usr/bin/env node
import * as fs from 'fs';
import * as path from 'path';
import { Command } from 'commander';
import { loadMappingConfig } from './config/MappingConfig';
import { parseJavaSource } from './parser/JavaSourceParser';
import { transform } from './transformer/Transformer';
import { emit } from './emitter/TsEmitter';

const program = new Command();

program
  .name('s2p')
  .description('Convert Selenium Java POMs/tests to Playwright TypeScript.')
  .version('0.1.0');

program
  .command('convert <inputFile>')
  .description('Convert a single .java file to .ts')
  .option('-o, --out <file>', 'Output .ts file (default: stdout)')
  .option('-c, --config <file>', 'Path to mappings.yaml')
  .action((inputFile: string, opts: { out?: string; config?: string }) => {
    const source = fs.readFileSync(inputFile, 'utf8');
    const cfg = loadMappingConfig(opts.config);
    const ir = parseJavaSource(source);
    const tsIr = transform(ir, cfg);
    const ts = emit(tsIr);

    if (opts.out) {
      fs.mkdirSync(path.dirname(opts.out), { recursive: true });
      fs.writeFileSync(opts.out, ts);
      console.error(`Wrote ${opts.out}`);
    } else {
      process.stdout.write(ts);
    }
  });

program.parseAsync(process.argv);
