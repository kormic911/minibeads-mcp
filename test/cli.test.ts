import { execFileSync, spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTracker, mbCommand, requireMb, type Tracker } from './helpers.js';

// Runs the built server as its own process, the way an MCP client starts it.
const projectRoot = resolve(import.meta.dirname, '..');
const cli = join(projectRoot, 'dist', 'cli.js');
let tracker: Tracker;

beforeAll(() => {
  requireMb();
  execFileSync(process.execPath, [join(projectRoot, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.build.json'], {
    cwd: projectRoot, stdio: 'pipe',
  });
  tracker = makeTracker();
});
afterAll(() => tracker?.dispose());

describe('the built command', () => {
  it('prints help and exits 0', () => {
    const run = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8' });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('--beads-dir');
  });

  it('exits 2 with a message on stderr when it can\'t find a tracker', () => {
    const run = spawnSync(process.execPath, [cli], { cwd: projectRoot, encoding: 'utf8', env: { ...process.env, MINIBEADS_DIR: join(tracker.root, 'nope') } });
    expect(run.status).toBe(2);
    expect(run.stdout).toBe('');
    expect(run.stderr).toMatch(/^minibeads-mcp: The tracker folder .* doesn't exist\./);
  });

  it('serves the tracker found from its working directory over stdio', async () => {
    const client = new Client({ name: 'cli-test', version: '1.0.0' });
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [cli, '--mb', mbCommand],
      cwd: tracker.root,
      stderr: 'pipe',
    }));
    try {
      await client.callTool({ name: 'create_issue', arguments: { title: 'From the CLI' } });
      await client.callTool({ name: 'add_note', arguments: { id: 'tst-1', text: 'one' } });
      const result = await client.callTool({ name: 'add_note', arguments: { id: 'tst-1', text: 'two' } });
      expect(JSON.parse((result.content as { text: string }[])[0]!.text)).toEqual({ id: 'tst-1', notes: 'one\n\ntwo' });
      expect(tracker.mb('show', 'tst-1', '--json')).toContain('one\\n\\ntwo');
    } finally {
      await client.close();
    }
  });
});
