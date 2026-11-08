// WI-01 — Config + env overrides (spec §3, §4, §10).
//
// Shared by daemon and client, so it lives at the project root rather than
// inside `daemon/`. Resolution order (later wins):
//
//   PRODUCTION_DEFAULTS <- config file <- env overrides
//
// The only env overrides are PI_MEMORY_SOCKET / PI_MEMORY_STORE_ROOT /
// PI_MEMORY_CONFIG (spec §4 [P]); everything else comes from the config
// file so prod changes stay deliberate (root-owned, sudo edit).

import fs from 'node:fs';

export interface LibrarianConfig {
  /** Pinned model id; daemon refuses to serve unless it is `loaded`. */
  model: string;
  /** llama.cpp router base URL. */
  llamaUrl: string;
  /** Sampling temperature for the librarian loop. */
  temperature: number;
  /** Tier-1 verbatim budget, tokens. */
  tier1Tokens: number;
  /** Tier-2 summary budget, tokens. */
  tier2Tokens: number;
  /** Tool-call cap per request (loop guard). */
  maxToolCalls: number;
  /** Max lint fix rounds after a failed post-write lint. */
  lintFixRounds: number;
  /** Store root: one subdirectory per project. */
  storeRoot: string;
  /** Unix socket path the daemon listens on. */
  socketPath: string;
}

export const PRODUCTION_DEFAULTS: LibrarianConfig = {
  model: 'HauhauCS/Qwen3.8-27B-Uncensored-HauhauCS-Aggressive-MTP-GGUF:Q2_K_P',
  llamaUrl: 'http://127.0.0.1:8080',
  temperature: 0.6,
  tier1Tokens: 1500,
  tier2Tokens: 500,
  maxToolCalls: 50,
  lintFixRounds: 2,
  storeRoot: '/opt/pi-memory/store',
  socketPath: '/opt/pi-memory/run/pi-memory.sock',
};

/** Config file path when PI_MEMORY_CONFIG is not set (spec §3). */
export const DEFAULT_CONFIG_PATH = '/opt/pi-memory/config.json';

export const ENV_SOCKET = 'PI_MEMORY_SOCKET';
export const ENV_STORE_ROOT = 'PI_MEMORY_STORE_ROOT';
export const ENV_CONFIG = 'PI_MEMORY_CONFIG';

type EnvLike = Record<string, string | undefined>;

/**
 * Load the effective config.
 *
 * - The config file is optional: a missing file means PRODUCTION_DEFAULTS;
 *   a malformed file (bad JSON, non-object top level) throws.
 * - Unknown keys in the file are ignored; known keys are type-validated.
 * - Empty env values are treated as unset.
 */
export function loadConfig(env: EnvLike = process.env): LibrarianConfig {
  const configPath = env[ENV_CONFIG] ?? DEFAULT_CONFIG_PATH;
  const fileValues = readConfigFile(configPath);
  return validate({
    ...PRODUCTION_DEFAULTS,
    ...fileValues,
    ...(env[ENV_SOCKET] ? { socketPath: env[ENV_SOCKET] } : {}),
    ...(env[ENV_STORE_ROOT] ? { storeRoot: env[ENV_STORE_ROOT] } : {}),
  });
}

function readConfigFile(configPath: string): Record<string, unknown> {
  let raw: string;
  try {
    raw = fs.readFileSync(configPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw err;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`config ${configPath}: not valid JSON (${(err as Error).message})`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`config ${configPath}: top level must be a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

function validate(values: Record<string, unknown>): LibrarianConfig {
  return {
    model: nonEmptyString(values, 'model'),
    llamaUrl: nonEmptyString(values, 'llamaUrl'),
    temperature: numberAtLeast(values, 'temperature', 0),
    tier1Tokens: intAtLeast(values, 'tier1Tokens', 1),
    tier2Tokens: intAtLeast(values, 'tier2Tokens', 1),
    maxToolCalls: intAtLeast(values, 'maxToolCalls', 1),
    lintFixRounds: intAtLeast(values, 'lintFixRounds', 0),
    storeRoot: nonEmptyString(values, 'storeRoot'),
    socketPath: nonEmptyString(values, 'socketPath'),
  };
}

function nonEmptyString(values: Record<string, unknown>, key: string): string {
  const v = values[key];
  if (typeof v !== 'string' || v === '') {
    throw new Error(`config "${key}" must be a non-empty string`);
  }
  return v;
}

function numberAtLeast(values: Record<string, unknown>, key: string, min: number): number {
  const v = values[key];
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min) {
    throw new Error(`config "${key}" must be a finite number >= ${min}`);
  }
  return v;
}

function intAtLeast(values: Record<string, unknown>, key: string, min: number): number {
  const v = values[key];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min) {
    throw new Error(`config "${key}" must be an integer >= ${min}`);
  }
  return v;
}
