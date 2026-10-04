#!/usr/bin/env node
// Thin wrapper over `torture prepare-subject`, kept for skill users. It takes
// the same arguments and passes the command's result and exit code through
// unchanged. Inside the TORTURE package (or its repository) it runs that
// package's own CLI; a skill directory copied out of the package uses the
// `torture` executable on PATH.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

function packagedCli() {
  const packageRoot = fileURLToPath(new URL('../../../', import.meta.url));
  try {
    if (JSON.parse(readFileSync(`${packageRoot}package.json`, 'utf8')).name !== 'torture') return null;
  } catch {
    return null;
  }
  for (const relative of ['src/cli.ts', 'dist/cli.js']) {
    if (existsSync(`${packageRoot}${relative}`)) return `${packageRoot}${relative}`;
  }
  return null;
}

const cli = packagedCli();
const args = ['prepare-subject', ...process.argv.slice(2)];
const result = cli
  ? spawnSync(process.execPath, [cli, ...args], { stdio: 'inherit' })
  : spawnSync('torture', args, { stdio: 'inherit' });
if (result.error) {
  const detail = `cannot run torture prepare-subject: ${result.error.message}`;
  process.stdout.write(`${JSON.stringify({ prepared: false, problem: 'torture-executable-unavailable', detail, exitCode: 21 }, null, 2)}\n`);
  process.exitCode = 21;
} else {
  process.exitCode = result.status ?? 1;
}
