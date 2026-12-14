import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');

function hasGitleaks(): boolean {
  try {
    execFileSync('gitleaks', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

test('secret scan: coingecko tree has no committed API keys', () => {
  if (hasGitleaks()) {
    execFileSync(
      'gitleaks',
      ['detect', '--source', join(root, 'coingecko'), '--no-git', '--redact'],
      { cwd: root, stdio: 'pipe' },
    );
    return;
  }

  let text = '';
  let exitStatus = 0;
  try {
    text = execFileSync(
      'rg',
      [
        '-n',
        '-g',
        '!node_modules',
        '-e',
        'CG-[A-Za-z0-9_-]{12,}',
        '-e',
        'x-cg-(demo|pro)-api-key\\s*[:=]\\s*[^\\s]+',
        '-e',
        'COINGECKO_API_KEY\\s*=\\s*[^\\s#]+',
        'coingecko',
        '.env.example',
      ],
      { cwd: root, encoding: 'utf8' },
    );
  } catch (error) {
    const err = error as { status?: number; stdout?: string };
    exitStatus = err.status ?? 1;
    text = err.stdout || '';
    if (exitStatus === 1 && !text.trim()) {
      // ripgrep exit 1 = no matches
      return;
    }
  }

  const offenders = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .filter(
      (line) =>
        !/your_|placeholder|REDACTED|example|COINGECKO_API_KEY=$|test\/client\.test\.ts|test\/demo-server\.test\.ts|test-not-a-real-key/i.test(
          line,
        ),
    );
  assert.deepEqual(offenders, [], `possible secrets:\n${offenders.join('\n')}`);
});
