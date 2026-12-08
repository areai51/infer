#!/usr/bin/env node
// infer: run an open model on a rented Modal GPU and plug it into Pi / T3 Code.
import { fileURLToPath } from 'node:url';
import { parseArgs, styleText } from 'node:util';
import { confirm, password, select } from '@inquirer/prompts';
import { ensureModalCli, ensureModalLogin, runModal } from './lib/modal.js';
import { loadConfig, loadModels, saveConfig, USER_MODELS_PATH } from './lib/store.js';
import { addToPi, piModelsPath } from './lib/pi.js';

const SERVER_PY = fileURLToPath(new URL('./modal/server.py', import.meta.url));
const APP_NAME = 'infer';
const IDLE_MINUTES = 10;
const READY_TIMEOUT_MS = 20 * 60 * 1000;

const GPU_LABELS = {
  A10: 'A10 · 24 GB',
  L40S: 'L40S · 48 GB',
  'RTX-PRO-6000': 'RTX PRO 6000 (Blackwell, like a 5090) · 96 GB',
  H100: 'H100 · 80 GB',
  H200: 'H200 · 141 GB',
  B200: 'B200 · 180 GB',
};

const HELP = `
${styleText('bold', 'infer')} — run your own AI model on a cloud GPU, then use it in Pi or T3 Code.

Usage:
  infer start [--model <id>]   Pick a model and start serving it
      [--gpu <type>]           Skip the GPU menu and use this Modal GPU (e.g. L40S, H100)
      [--context <tokens>]     Use a bigger or smaller context window (e.g. 262144)
      [--pi]                   Add the model to Pi and T3 Code without asking
  infer stop                   Shut the GPU server down
  infer logs [--follow]        Show the GPU server's logs (use --follow to stream them live)
  infer models                 List the models you can run

Add your own models in ${USER_MODELS_PATH}
`;

const step = (n, text) => console.log(`\n${styleText('cyan', `[${n}/4]`)} ${styleText('bold', text)}`);
const ok = (text) => console.log(`${styleText('green', '✔')} ${text}`);

async function chooseModel(models, requestedId, interactive) {
  if (requestedId) {
    const model = models.find((m) => m.id === requestedId);
    if (!model) throw new Error(`Unknown model "${requestedId}". Run \`infer models\` to see the list.`);
    return model;
  }
  if (!interactive) {
    console.log(styleText('dim', '  (No menu here, so using the default. Pick another with --model; see `infer models`.)'));
    return models[0];
  }
  return select({
    message: 'Which model do you want to run?',
    choices: models.map((m) => ({
      name: `${m.name}  ${styleText('dim', `(recommended GPU: ${GPU_LABELS[m.gpu] ?? m.gpu})`)}`,
      value: m,
      description: m.description,
    })),
  });
}

async function waitUntilReady(baseUrl, apiKey) {
  const started = Date.now();
  const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
  let i = 0;
  // Animate only in a real terminal; elsewhere every frame would print as text.
  const live = process.stdout.isTTY;
  if (!live) console.log('Starting the GPU and loading the model (the first start can take several minutes)…');
  const tick = live
    ? setInterval(() => {
        const secs = Math.round((Date.now() - started) / 1000);
        process.stdout.write(`\r${frames[i++ % frames.length]} Starting the GPU and loading the model… ${secs}s `);
      }, 100)
    : undefined;
  try {
    while (Date.now() - started < READY_TIMEOUT_MS) {
      try {
        const res = await fetch(`${baseUrl}/models`, {
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(60_000),
        });
        if (res.ok) return;
        // Modal's proxy rejects a wrong token immediately; waiting longer will not help.
        if (res.status === 401 || res.status === 403) {
          throw new Error(
            `Modal rejected the proxy token (HTTP ${res.status}). Check it belongs to the same Modal workspace as this deploy, ` +
              'then run `infer start` again. Create one at https://modal.com/settings/proxy-auth-tokens.',
          );
        }
      } catch (err) {
        if (err.message.startsWith('Modal rejected')) throw err;
        // Not up yet: Modal holds or drops requests while the server boots.
      }
      await new Promise((r) => setTimeout(r, 5000));
    }
    throw new Error('The model did not come up within 20 minutes. Run `infer logs` to see what the server printed.');
  } finally {
    if (live) {
      clearInterval(tick);
      process.stdout.write('\r\x1b[K');
    }
  }
}

// Lets the user pick any Modal GPU; the cursor starts on the model's recommended one.
async function chooseGpu(model, requestedGpu, interactive) {
  if (requestedGpu || !interactive) return requestedGpu;
  const label = (id) => GPU_LABELS[id] ?? id;
  const ids = Object.keys(GPU_LABELS);
  if (!ids.includes(model.gpu)) ids.push(model.gpu);
  return select({
    message: 'Which GPU do you want to run it on?',
    default: model.gpu,
    choices: ids.map((id) => ({
      name: id === model.gpu ? `${label(id)}  ${styleText('dim', '(recommended)')}` : label(id),
      value: id,
    })),
  });
}

function withOverrides(model, { gpu, context }) {
  const result = { ...model, gpu: gpu ?? model.gpu };
  if (context) {
    const tokens = Number(context);
    if (!Number.isInteger(tokens) || tokens < 1024) throw new Error('--context must be a whole number of tokens, at least 1024.');
    const args = [...result.args];
    const i = args.indexOf('--context');
    if (i === -1) args.push('--context', String(tokens));
    else args[i + 1] = String(tokens);
    Object.assign(result, { args, contextWindow: tokens });
  }
  return result;
}

async function start({ model: requestedId, gpu, context, pi }) {
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  console.log(styleText('bold', '\n⚡ infer — your own AI model, running in the cloud'));

  step(1, 'Connecting to Modal');
  const cli = await ensureModalCli({ interactive });
  await ensureModalLogin(cli, { interactive });
  ok('Modal account connected');

  step(2, 'Choosing a model');
  const chosen = await chooseModel(loadModels(), requestedId, interactive);
  const model = withOverrides(chosen, { gpu: await chooseGpu(chosen, gpu, interactive), context });
  ok(`${model.name} on an ${GPU_LABELS[model.gpu] ?? model.gpu} GPU`);

  let apiKey = process.env.INFER_PROXY_TOKEN || loadConfig().proxyToken;
  if (!apiKey && interactive) {
    console.log('\nCreate a Modal proxy token at https://modal.com/settings/proxy-auth-tokens.');
    apiKey = await password({ message: 'Proxy token (token ID.token secret):', mask: '*' });
  }
  if (!/^wk-[^.\s]+\.ws-[^.\s]+$/.test(apiKey || '')) {
    throw new Error('A Modal proxy token is required in the form wk-... .ws-... (without spaces). Set INFER_PROXY_TOKEN or run interactively. Create one at https://modal.com/settings/proxy-auth-tokens.');
  }
  saveConfig({ ...loadConfig(), proxyToken: apiKey });
  const env = {
    INFER_CONFIG: JSON.stringify({ model, gpu: model.gpu, idleMinutes: IDLE_MINUTES }),
  };

  step(3, 'Setting up the server (the first run downloads the model, which can take a while)');
  await runModal(cli, ['run', `${SERVER_PY}::download`], { env });
  // A still-warm container from a previous deploy would answer the readiness check
  // with the old model or GPU, so shut the old app down first (no-op if none).
  await runModal(cli, ['app', 'stop', '--yes', APP_NAME], { quiet: true, showErrors: false }).catch(() => {});
  const deployOutput = await runModal(cli, ['deploy', '--name', APP_NAME, SERVER_PY], { env, quiet: true });
  const url = deployOutput.match(/https:\/\/\S+\.modal\.run/)?.[0];
  if (!url) {
    console.error(deployOutput);
    throw new Error('Deployed, but could not find the server address in Modal\'s output.');
  }
  const baseUrl = `${url}/v1`;
  saveConfig({ ...loadConfig(), deployment: { baseUrl, modelId: model.id } });
  ok('Server deployed');

  step(4, 'Starting the model');
  console.log(styleText('dim', '  Taking long? In another terminal run `infer logs --follow` to watch the server.'));
  await waitUntilReady(baseUrl, apiKey);
  ok(`${model.name} is live!`);

  console.log(`
${styleText('bold', 'Your model')}
  Address (base URL): ${styleText('cyan', baseUrl)}
  API key:            ${styleText('cyan', apiKey)}
  Model:              ${styleText('cyan', model.id)}
`);

  const wantsPi = pi || (interactive && (await confirm({ message: 'Add this model to Pi (also used by T3 Code)?', default: true })));
  if (wantsPi) {
    const file = addToPi({ baseUrl, apiKey, model });
    ok(`Added to ${file}`);
    console.log(`  In Pi, pick it with ${styleText('cyan', '/model')} → "${model.name} · infer".`);
    console.log('  In T3 Code, choose the Pi agent, then the same model.');
  } else {
    console.log('  Any app that supports "OpenAI-compatible" providers can use the address and key above.');
    if (!interactive) console.log(`  To add it to Pi and T3 Code, run this again with ${styleText('cyan', '--pi')}.`);
  }

  console.log(
    styleText(
      'dim',
      `\nThe GPU switches itself off after ${IDLE_MINUTES} idle minutes, so you only pay while you use it.\n` +
        'The next request wakes it again (about a minute). Run `infer stop` to shut it down now.',
    ),
  );
}

async function logs({ follow }) {
  const cli = await ensureModalCli({ interactive: false });
  await runModal(cli, ['app', 'logs', ...(follow ? ['-f'] : []), APP_NAME]);
}

async function stop() {
  const cli = await ensureModalCli({ interactive: false });
  await runModal(cli, ['app', 'stop', '--yes', APP_NAME], { quiet: true });
  ok('Stopped. No GPU is running. Run `infer start` to bring it back.');
}

function listModels() {
  for (const m of loadModels()) {
    console.log(`${styleText('bold', m.id)}  ${m.name} — ${GPU_LABELS[m.gpu] ?? m.gpu} GPU`);
    if (m.description) console.log(`  ${styleText('dim', m.description)}`);
  }
  console.log(`\nAdd your own models in ${USER_MODELS_PATH} (Pi config: ${piModelsPath()})`);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { model: { type: 'string', short: 'm' }, gpu: { type: 'string' }, context: { type: 'string' }, pi: { type: 'boolean' }, follow: { type: 'boolean', short: 'f' }, help: { type: 'boolean', short: 'h' } },
  });
  const command = positionals[0];
  if (values.help || !command) return console.log(HELP);
  if (command === 'start') return start(values);
  if (command === 'stop') return stop();
  if (command === 'logs') return logs(values);
  if (command === 'models') return listModels();
  console.log(`Unknown command "${command}".\n${HELP}`);
  process.exitCode = 1;
}

main().catch((err) => {
  // Ctrl+C inside a prompt.
  if (err?.name === 'ExitPromptError') return console.log('\nCancelled.');
  console.error(`\n${styleText('red', '✖')} ${err.message}`);
  process.exitCode = 1;
});
