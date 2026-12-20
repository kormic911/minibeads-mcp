import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigError, findBeadsDir, resolveOptions, usage } from '../src/config.js';
import { main } from '../src/index.js';
import { MbClient, MbError, execRunner, type Runner } from '../src/mb.js';
import { connect } from './helpers.js';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'minibeads-mcp-unit-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function tracker(at = root): string {
  const dir = join(at, '.minibeads');
  mkdirSync(dir, { recursive: true });
  return dir;
}

describe('resolveOptions', () => {
  it('finds the nearest .minibeads folder above the working directory', () => {
    const dir = tracker();
    const deep = join(root, 'a', 'b');
    mkdirSync(deep, { recursive: true });
    expect(resolveOptions([], {}, deep)).toEqual({ command: 'mb', beadsDir: dir });
    expect(findBeadsDir(deep)).toBe(dir);
  });

  it('reports when there is no tracker at or above the folder', () => {
    expect(findBeadsDir(root)).toBeUndefined();
    expect(() => resolveOptions([], {}, root)).toThrow(/No \.minibeads folder/);
  });

  it('prefers arguments, then environment variables', () => {
    const fromArgs = tracker(join(root, 'args'));
    const fromEnv = tracker(join(root, 'env'));
    const env = { MINIBEADS_DIR: fromEnv, MB_PATH: 'env-mb', MB_ACTOR: 'env-actor', MB_TIMEOUT_MS: '500' };

    expect(resolveOptions([], env, root)).toEqual({ command: 'env-mb', beadsDir: fromEnv, actor: 'env-actor', timeoutMs: 500 });
    expect(resolveOptions(['--beads-dir', 'args/.minibeads', '--mb=/bin/mb', '--actor', 'me', '--timeout=9'], env, root))
      .toEqual({ command: '/bin/mb', beadsDir: fromArgs, actor: 'me', timeoutMs: 9 });
  });

  it('rejects bad options with a message for the person starting it', () => {
    tracker();
    expect(() => resolveOptions(['--nope'], {}, root)).toThrow(ConfigError);
    expect(() => resolveOptions(['stray'], {}, root)).toThrow(/Unknown argument "stray"/);
    expect(() => resolveOptions(['--actor'], {}, root)).toThrow('--actor needs a value.');
    expect(() => resolveOptions(['--actor='], {}, root)).toThrow('--actor needs a value.');
    expect(() => resolveOptions(['--timeout', '0'], {}, root)).toThrow(/whole number/);
    expect(() => resolveOptions([], { MB_TIMEOUT_MS: '1.5' }, root)).toThrow(/whole number/);
    expect(() => resolveOptions(['--beads-dir', 'missing'], {}, root)).toThrow(/doesn't exist/);
    writeFileSync(join(root, 'file'), '');
    expect(() => resolveOptions(['--beads-dir', 'file'], {}, root)).toThrow(/doesn't exist/);
  });

  it('ignores an empty actor', () => {
    tracker();
    expect(resolveOptions([], { MB_ACTOR: '' }, root)).toEqual({ command: 'mb', beadsDir: join(root, '.minibeads') });
  });
});

describe('MbClient', () => {
  const answer = (result: Partial<Awaited<ReturnType<Runner>>>): { runner: Runner; calls: string[][] } => {
    const calls: string[][] = [];
    return {
      calls,
      runner: async (_command, args) => {
        calls.push([...args]);
        return { stdout: '', stderr: '', exitCode: 0, failed: false, ...result };
      },
    };
  };

  it('sends the tracker folder, actor and --json with every call', async () => {
    const { runner, calls } = answer({ stdout: '[1]' });
    const client = new MbClient({ command: 'mb', beadsDir: 'D:/t/.minibeads', actor: 'me' }, runner);
    expect(await client.json(['list'])).toEqual({ data: [1], warnings: '' });
    expect(calls).toEqual([['--mb-beads-dir', 'D:/t/.minibeads', '--actor', 'me', 'list', '--json']]);
    expect(client.beadsDir).toBe('D:/t/.minibeads');
  });

  it('treats empty output as no data', async () => {
    const { runner } = answer({ stdout: '  \n', stderr: ' careful \n' });
    expect(await new MbClient({ command: 'mb', beadsDir: 'x' }, runner).json(['x'])).toEqual({ data: null, warnings: 'careful' });
  });

  it('reports output that is not JSON', async () => {
    const { runner } = answer({ stdout: 'Updated issue: tst-1' });
    await expect(new MbClient({ command: 'mb', beadsDir: 'x' }, runner).json(['x'])).rejects.toThrow(/isn't JSON: Updated issue/);
  });

  it('turns a failed call into an MbError with mb\'s message', async () => {
    const client = (result: Partial<Awaited<ReturnType<Runner>>>) =>
      new MbClient({ command: 'mb', beadsDir: 'x' }, answer({ failed: true, exitCode: 1, ...result }).runner);

    await expect(client({ stderr: 'Error: Issue not found: tst-9\n' }).run(['show'])).rejects.toMatchObject({
      name: 'MbError', message: 'Issue not found: tst-9', exitCode: 1, args: ['show'],
    });
    await expect(client({ stdout: 'Error: from stdout' }).run(['x'])).rejects.toThrow('from stdout');
    await expect(client({ exitCode: 3 }).run(['x'])).rejects.toThrow('mb exited with code 3');
  });

  it('runs real programs without a shell and reports a missing one', async () => {
    const node = await execRunner(process.execPath, ['-e', 'process.stdout.write("a $HOME b"); process.stderr.write("w")'], 10_000);
    expect(node).toEqual({ stdout: 'a $HOME b', stderr: 'w', exitCode: 0, failed: false });

    const exit = await execRunner(process.execPath, ['-e', 'process.exit(4)'], 10_000);
    expect(exit).toMatchObject({ exitCode: 4, failed: true });

    const missing = await execRunner(join(root, 'no-such-mb'), [], 10_000);
    expect(missing.failed).toBe(true);
    expect(missing.exitCode).toBeNull();
    expect(missing.stderr).toMatch(/ENOENT/);
  });

  it('gives an MbError with the args it ran', () => {
    expect(new MbError('m', ['a'], 2)).toMatchObject({ message: 'm', args: ['a'], exitCode: 2, name: 'MbError' });
  });
});

describe('main', () => {
  const io = () => {
    const out = { stdout: '', stderr: '' };
    return { out, io: { stdout: (t: string) => { out.stdout += t; }, stderr: (t: string) => { out.stderr += t; } } };
  };

  it('prints help', async () => {
    for (const flag of ['--help', '-h']) {
      const { out, io: sink } = io();
      expect(await main([flag], {}, root, sink, () => { throw new Error('not started'); })).toBe(0);
      expect(out.stdout).toBe(`${usage}\n`);
    }
  });

  it('reports a configuration problem on stderr with exit code 2', async () => {
    const { out, io: sink } = io();
    expect(await main([], {}, root, sink, () => { throw new Error('not started'); })).toBe(2);
    expect(out).toEqual({ stdout: '', stderr: expect.stringMatching(/^minibeads-mcp: No \.minibeads folder/) });
  });

  it('serves tools over the transport it is given', async () => {
    tracker();
    const [client, server] = InMemoryTransport.createLinkedPair();
    const { io: sink } = io();
    expect(await main([], { MB_PATH: 'mb' }, root, sink, () => server)).toBe(0);
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const mcp = new Client({ name: 't', version: '1' });
    await mcp.connect(client);
    expect((await mcp.listTools()).tools.length).toBeGreaterThan(10);
    await mcp.close();
  });

  it('lets unexpected errors through', async () => {
    tracker();
    const { io: sink } = io();
    await expect(main([], {}, root, sink, () => { throw new Error('boom'); })).rejects.toThrow('boom');
  });
});

describe('tool errors that are not mb errors', () => {
  it('surface as protocol errors, not tool results', async () => {
    const broken = new MbClient({ command: 'mb', beadsDir: 'x' }, async () => { throw new TypeError('runner broke'); });
    const tools = await connect(broken);
    await expect(tools.client.callTool({ name: 'stats', arguments: {} })).resolves.toMatchObject({ isError: true });
    await tools.close();
  });

  it('reports mb answering a one-issue command with nothing', async () => {
    const empty = new MbClient({ command: 'mb', beadsDir: 'x' }, async () => ({ stdout: '[]', stderr: '', exitCode: 0, failed: false }));
    const tools = await connect(empty);
    expect(await tools.fails('show_issue', { id: 'tst-1' })).toBe('mb returned no issue.');
    const nothing = new MbClient({ command: 'mb', beadsDir: 'x' }, async () => ({ stdout: '', stderr: '', exitCode: 0, failed: false }));
    const again = await connect(nothing);
    expect(await again.ok('list_issues')).toEqual([]);
    expect(await again.fails('show_issue', { id: 'tst-1' })).toBe('mb returned no issue.');
    await tools.close();
    await again.close();
  });
});
