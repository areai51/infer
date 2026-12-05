// Registers the running model with the Pi coding agent (which T3 Code can drive)
// as an OpenAI-compatible provider named "infer" in <agent-dir>/models.json.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function piModelsPath() {
  const agentDir = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), '.pi', 'agent');
  return path.join(agentDir, 'models.json');
}

export function addToPi({ baseUrl, apiKey, model }) {
  const file = piModelsPath();
  let data = {};
  if (fs.existsSync(file)) {
    try {
      data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      // Never overwrite a file we cannot fully understand (it may hold other providers).
      throw new Error(`${file} could not be read as JSON, so it was left unchanged.`);
    }
  }

  data.providers ??= {};
  data.providers.infer = {
    baseUrl,
    api: 'openai-completions',
    apiKey,
    models: [{ id: model.id, name: `${model.name} · infer`, contextWindow: model.contextWindow }],
  };

  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Write a temp file and rename it so a crash cannot leave a half-written config.
  const tmp = `${file}.infer-tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
  return file;
}
