/**
 * Load @solana/web3.js and @solana/spl-token from mesh/node_modules when the root
 * package does not declare them (keeps the hackathon module light).
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

// Soft types — packages live under mesh/node_modules, not the root package.json.
export type SolanaWeb3 = any;
export type SolanaSplToken = any;

function tryRequire<T>(candidates: string[]): T {
  const errors: string[] = [];
  for (const id of candidates) {
    try {
      return require(id) as T;
    } catch (error) {
      errors.push(`${id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(
    `Unable to load Solana SDK. Install mesh deps (npm --prefix mesh install) or add @solana/web3.js + @solana/spl-token. Tried:\n${errors.join('\n')}`,
  );
}

export function loadSolanaWeb3(): SolanaWeb3 {
  const rootModules = join(here, '../../node_modules');
  const meshRoot = join(here, '../../mesh/node_modules');
  return tryRequire<SolanaWeb3>([
    '@solana/web3.js',
    join(rootModules, '@solana/web3.js'),
    join(meshRoot, '@solana/web3.js'),
  ]);
}

export function loadSplToken(): SolanaSplToken {
  const rootModules = join(here, '../../node_modules');
  const meshRoot = join(here, '../../mesh/node_modules');
  return tryRequire<SolanaSplToken>([
    '@solana/spl-token',
    join(rootModules, '@solana/spl-token'),
    join(meshRoot, '@solana/spl-token'),
  ]);
}
