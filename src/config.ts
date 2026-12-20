import { existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { MbOptions } from './mb.js';

export const usage = `minibeads-mcp: an MCP server (stdio) for a minibeads issue tracker.

Options (each also has an environment variable):
  --beads-dir <dir>  The tracker's .minibeads folder           MINIBEADS_DIR
                     Default: the nearest .minibeads folder at or above the working directory.
  --mb <path>        The mb executable                          MB_PATH (default: mb on PATH)
  --actor <name>     Actor recorded in mb's audit trail         MB_ACTOR
  --timeout <ms>     Time limit for each mb call                MB_TIMEOUT_MS (default: 30000)
  --help             Show this help`;

/** Thrown when the options can't name a tracker. The message is meant for the person starting the server. */
export class ConfigError extends Error {
  override name = 'ConfigError';
}

/** Builds the mb options from command-line arguments, then environment variables, then defaults. */
export function resolveOptions(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
): MbOptions {
  const flags = parseFlags(argv);
  const timeoutText = flags.timeout ?? env.MB_TIMEOUT_MS;
  const timeoutMs = timeoutText === undefined ? undefined : Number(timeoutText);
  if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs <= 0)) {
    throw new ConfigError(`The timeout must be a whole number of milliseconds above 0, not "${timeoutText}".`);
  }

  const named = flags['beads-dir'] ?? env.MINIBEADS_DIR;
  const beadsDir = named === undefined ? findBeadsDir(cwd) : resolve(cwd, named);
  if (beadsDir === undefined) {
    throw new ConfigError(`No .minibeads folder at or above ${cwd}. Pass --beads-dir or set MINIBEADS_DIR.`);
  }
  if (!isDirectory(beadsDir)) {
    throw new ConfigError(`The tracker folder ${beadsDir} doesn't exist.`);
  }

  const actor = flags.actor ?? env.MB_ACTOR;
  return {
    command: flags.mb ?? env.MB_PATH ?? 'mb',
    beadsDir,
    ...(actor ? { actor } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  };
}

/** The nearest `.minibeads` folder at or above `start`. */
export function findBeadsDir(start: string): string | undefined {
  let dir = resolve(start);
  for (;;) {
    const candidate = join(dir, '.minibeads');
    if (isDirectory(candidate)) {
      return candidate;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return undefined;
    }
    dir = parent;
  }
}

const valueFlags = new Set(['beads-dir', 'mb', 'actor', 'timeout']);

function parseFlags(argv: readonly string[]): Record<string, string> {
  const flags: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(arg);
    if (!match || !valueFlags.has(match[1]!)) {
      throw new ConfigError(`Unknown argument "${arg}".\n\n${usage}`);
    }
    const value = match[2] ?? argv[++i];
    if (value === undefined || value === '') {
      throw new ConfigError(`--${match[1]} needs a value.`);
    }
    flags[match[1]!] = value;
  }
  return flags;
}

function isDirectory(path: string): boolean {
  return existsSync(path) && statSync(path).isDirectory();
}
