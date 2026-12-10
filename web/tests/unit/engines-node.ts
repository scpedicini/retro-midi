// Loads the WASM engines in Node for tests.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import createEngines, { type Engines } from '../../engines/dist/engines.mjs';

const wasm = readFileSync(fileURLToPath(new URL('../../engines/dist/engines.wasm', import.meta.url)));

export function loadEngines(): Promise<Engines> {
  return createEngines({ wasmBinary: wasm, print() {}, printErr() {} });
}

export const repo = (p: string) => fileURLToPath(new URL('../../../' + p, import.meta.url));
