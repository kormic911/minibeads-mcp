import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { MbClient } from '../src/mb.js';
import { createServer } from '../src/server.js';

/** The real mb. Tests need it: set MB_PATH, or put mb on PATH. */
export const mbCommand = process.env.MB_PATH ?? 'mb';

export function requireMb(): void {
  try {
    execFileSync(mbCommand, ['--version'], { stdio: 'pipe' });
  } catch {
    throw new Error(`These tests run the real mb and couldn't start "${mbCommand}". Set MB_PATH to mb's path.`);
  }
}

export interface Tracker {
  root: string;
  beadsDir: string;
  mb: (...args: string[]) => string;
  dispose: () => void;
}

/** A throwaway tracker with the prefix `tst`. */
export function makeTracker(): Tracker {
  const root = mkdtempSync(join(tmpdir(), 'minibeads-mcp-'));
  execFileSync(mbCommand, ['init', '--prefix', 'tst'], { cwd: root, stdio: 'pipe' });
  const beadsDir = join(root, '.minibeads');
  return {
    root,
    beadsDir,
    mb: (...args) => execFileSync(mbCommand, ['--mb-beads-dir', beadsDir, ...args], { encoding: 'utf8' }),
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
}

export interface Connected {
  client: Client;
  /** Calls a tool and returns its text, failing the test if the tool reports an error. */
  ok: (name: string, args?: Record<string, unknown>) => Promise<any>;
  /** Calls a tool that should fail and returns its error text. */
  fails: (name: string, args?: Record<string, unknown>) => Promise<string>;
  close: () => Promise<void>;
}

export async function connect(mb: MbClient): Promise<Connected> {
  const server = createServer(mb);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(clientSide);

  const text = async (name: string, args: Record<string, unknown>, wantError: boolean) => {
    const result = await client.callTool({ name, arguments: args });
    const body = (result.content as { type: string; text: string }[]).map((part) => part.text).join('\n');
    if (Boolean(result.isError) !== wantError) {
      throw new Error(`${name} ${wantError ? 'succeeded' : 'failed'} unexpectedly: ${body}`);
    }
    return body;
  };

  return {
    client,
    ok: async (name, args = {}) => {
      const body = await text(name, args, false);
      const [json, warnings] = body.split('\n\nmb warnings:\n');
      const data = JSON.parse(json!);
      return warnings === undefined ? data : { data, warnings };
    },
    fails: (name, args = {}) => text(name, args, true),
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}
