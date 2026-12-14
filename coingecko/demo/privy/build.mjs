/**
 * Build the Devnet Privy panel bundle using web/node_modules (@privy-io/react-auth).
 * Skips cleanly when Privy deps are unavailable (agent VMs often cannot exercise Privy UI).
 *
 *   node coingecko/demo/privy/build.mjs
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../../..');
const outDir = join(here, 'dist');
const webModules = join(root, 'web/node_modules');
const privyPkg = join(webModules, '@privy-io/react-auth/package.json');

mkdirSync(outDir, { recursive: true });

if (!existsSync(privyPkg)) {
  const stub = `/* Privy panel stub — web/node_modules/@privy-io/react-auth missing. */\nconsole.info('[coingecko-demo] Privy panel not built');`;
  writeFileSync(join(outDir, 'privy-panel.js'), stub);
  writeFileSync(
    join(outDir, 'build-status.json'),
    JSON.stringify({ status: 'skipped', reason: 'privy_deps_missing' }, null, 2),
  );
  console.log(JSON.stringify({ status: 'skipped', reason: 'privy_deps_missing' }));
  process.exit(0);
}

const args = [
  join(here, 'main.jsx'),
  '--bundle',
  '--format=esm',
  '--outfile=' + join(outDir, 'privy-panel.js'),
  '--jsx=automatic',
  '--platform=browser',
  '--target=es2022',
];

const result = spawnSync('npx', ['--yes', 'esbuild', ...args], {
  cwd: root,
  encoding: 'utf8',
  env: { ...process.env, NODE_PATH: webModules },
});

if (result.status !== 0) {
  writeFileSync(
    join(outDir, 'build-status.json'),
    JSON.stringify(
      { status: 'failed', stderr: (result.stderr || result.stdout || '').slice(0, 2000) },
      null,
      2,
    ),
  );
  console.error(result.stderr || result.stdout);
  writeFileSync(
    join(outDir, 'privy-panel.js'),
    `/* Privy panel build failed */\nconsole.warn(${JSON.stringify(String(result.stderr || 'build failed').slice(0, 500))});`,
  );
  console.log(JSON.stringify({ status: 'failed_soft' }));
  process.exit(0);
}

writeFileSync(join(outDir, 'build-status.json'), JSON.stringify({ status: 'ok' }, null, 2));
console.log(JSON.stringify({ status: 'ok', outfile: join(outDir, 'privy-panel.js') }));
