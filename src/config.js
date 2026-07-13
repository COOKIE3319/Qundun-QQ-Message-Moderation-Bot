import fs from 'node:fs';
import path from 'node:path';

function parseEnv(source) {
  const values = {};
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const separator = line.indexOf('=');
    if (separator < 1) continue;
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

export function loadEnvironment(rootDir = process.cwd()) {
  const envPath = path.join(rootDir, '.env');
  if (fs.existsSync(envPath)) {
    const values = parseEnv(fs.readFileSync(envPath, 'utf8'));
    for (const [key, value] of Object.entries(values)) {
      if (process.env[key] === undefined) process.env[key] = value;
    }
  }

  const dataDir = path.resolve(rootDir, process.env.DATA_DIR || './data');
  fs.mkdirSync(path.join(dataDir, 'media'), { recursive: true });

  return {
    rootDir,
    host: process.env.HOST || '127.0.0.1',
    port: Number(process.env.PORT || 8787),
    dataDir,
    databasePath: path.join(dataDir, 'qqun-check.sqlite3'),
    napcatUrl: process.env.NAPCAT_WS_URL || '',
    napcatToken: process.env.NAPCAT_TOKEN || '',
    modelBaseUrl: (process.env.MODEL_BASE_URL || 'http://127.0.0.1:1234/v1').replace(/\/$/, ''),
    modelName: process.env.MODEL_NAME || 'google/gemma-4-12b-qat',
    modelApiKey: process.env.MODEL_API_KEY || 'lm-studio'
  };
}
