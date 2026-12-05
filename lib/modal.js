// Everything that talks to Modal: finding (or installing) its command-line tool,
// signing in, and running deploy/stop.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { styleText } from 'node:util';
import { confirm, input, password, select } from '@inquirer/prompts';

const PYTHONS = process.platform === 'win32' ? ['py', 'python'] : ['python3', 'python'];

function succeeds(cmd, args) {
  return spawnSync(cmd, args, { stdio: 'ignore' }).status === 0;
}

function findModalCli() {
  if (succeeds('modal', ['--version'])) return ['modal'];
  // `python -m modal` works even when pip's script folder is not on PATH.
  const py = PYTHONS.find((p) => succeeds(p, ['-m', 'modal', '--version']));
  return py ? [py, '-m', 'modal'] : null;
}

// Returns the command prefix used to run Modal, installing Modal if the user agrees.
export async function ensureModalCli({ interactive }) {
  const found = findModalCli();
  if (found) return found;

  const py = PYTHONS.find((p) => succeeds(p, ['--version']));
  if (!py) {
    throw new Error(
      'infer uses Modal\'s free tool, which needs Python.\n' +
        'Install Python from https://www.python.org/downloads/ and run `infer start` again.',
    );
  }

  console.log("\ninfer rents GPUs from Modal (modal.com) and needs Modal's free command-line tool.");
  const install = interactive && (await confirm({ message: 'Install it now?', default: true }));
  if (!install) {
    throw new Error(`Install it with \`${py} -m pip install modal\`, then run \`infer start\` again.`);
  }

  const result = spawnSync(py, ['-m', 'pip', 'install', '--user', '--upgrade', 'modal'], { stdio: 'inherit' });
  const cli = result.status === 0 && succeeds(py, ['-m', 'modal', '--version']) ? [py, '-m', 'modal'] : null;
  if (!cli) {
    throw new Error(
      'Installing Modal did not work. Try `pipx install modal` (or `uv tool install modal`),\n' +
        'then run `infer start` again.',
    );
  }
  return cli;
}

function hasModalToken() {
  if (process.env.MODAL_TOKEN_ID && process.env.MODAL_TOKEN_SECRET) return true;
  const file = process.env.MODAL_CONFIG_PATH || path.join(os.homedir(), '.modal.toml');
  return fs.existsSync(file) && /token_id\s*=/.test(fs.readFileSync(file, 'utf8'));
}

// Makes sure Modal has an API token, asking the user for one if it is missing.
export async function ensureModalLogin(cli, { interactive }) {
  if (hasModalToken()) return;
  if (!interactive) {
    throw new Error('No Modal API key found. Set MODAL_TOKEN_ID and MODAL_TOKEN_SECRET, or run `infer start` in a terminal.');
  }

  console.log(
    `\n${styleText('bold', 'Connect your Modal account')}\n` +
      'Modal runs the GPU and bills you per second while it is busy. No account yet? Sign up free at https://modal.com\n',
  );
  const how = await select({
    message: 'How do you want to connect?',
    choices: [
      { name: 'Sign in with my web browser (easiest)', value: 'browser' },
      { name: 'Paste an API token from modal.com/settings/tokens', value: 'paste' },
    ],
  });

  let result;
  if (how === 'browser') {
    result = spawnSync(cli[0], [...cli.slice(1), 'token', 'new'], { stdio: 'inherit' });
  } else {
    const tokenId = (await input({ message: 'Token ID (starts with ak-):', required: true })).trim();
    const tokenSecret = (await password({ message: 'Token secret (starts with as-):', mask: '*' })).trim();
    result = spawnSync(cli[0], [...cli.slice(1), 'token', 'set', '--token-id', tokenId, '--token-secret', tokenSecret], {
      stdio: 'inherit',
    });
  }
  if (result.status !== 0 || !hasModalToken()) {
    throw new Error('Could not connect to Modal. Check your token and run `infer start` again.');
  }
}

// Runs a Modal command. With `quiet`, output is captured and only shown on failure.
export function runModal(cli, args, { env, quiet = false, showErrors = true } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cli[0], [...cli.slice(1), ...args], {
      env: { ...process.env, ...env },
      stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    });
    let output = '';
    if (quiet) {
      child.stdout.on('data', (chunk) => (output += chunk));
      child.stderr.on('data', (chunk) => (output += chunk));
    }
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) return resolve(output);
      if (quiet && showErrors) console.error(output);
      reject(new Error(`Modal command failed: modal ${args.join(' ')}`));
    });
  });
}
