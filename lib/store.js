// Local state in ~/.infer: the endpoint's API key, the last deployment, and the
// optional user model list that extends the built-in one.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export const INFER_DIR = path.join(os.homedir(), '.infer');
const CONFIG_PATH = path.join(INFER_DIR, 'config.json');
export const USER_MODELS_PATH = path.join(INFER_DIR, 'models.json');
const BUILTIN_MODELS_PATH = new URL('../models.json', import.meta.url);

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`Could not read ${file}: ${err.message}. Fix or delete that file and try again.`);
  }
}

export function loadConfig() {
  return readJson(CONFIG_PATH, {});
}

export function saveConfig(config) {
  fs.mkdirSync(INFER_DIR, { recursive: true, mode: 0o700 });
  // The file holds the endpoint's API key, so keep it private to this user.
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
}

// One key per machine, reused across restarts so tools configured once keep working.
export function getApiKey() {
  const config = loadConfig();
  if (!config.apiKey) {
    config.apiKey = `infer-${crypto.randomBytes(24).toString('base64url')}`;
    saveConfig(config);
  }
  return config.apiKey;
}

// Built-in models, plus any in ~/.infer/models.json (same id replaces the built-in).
export function loadModels() {
  const builtin = JSON.parse(fs.readFileSync(BUILTIN_MODELS_PATH, 'utf8'));
  const user = readJson(USER_MODELS_PATH, []);
  if (!Array.isArray(user)) throw new Error(`${USER_MODELS_PATH} must contain a list of models.`);

  const byId = new Map(builtin.map((m) => [m.id, m]));
  for (const model of user) {
    const missing = ['id', 'name', 'repo'].filter((key) => !model[key]);
    if (missing.length) {
      throw new Error(`A model in ${USER_MODELS_PATH} is missing: ${missing.join(', ')}.`);
    }
    // The id names the model's folder on the Modal volume.
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(model.id)) {
      throw new Error(`Model id "${model.id}" may only use letters, numbers, ".", "_" and "-".`);
    }
    byId.set(model.id, { gpu: 'A10', args: [], contextWindow: 32768, ...model });
  }
  return [...byId.values()];
}
