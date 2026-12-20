import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MbClient } from '../src/mb.js';
import { serverName } from '../src/server.js';
import { connect, makeTracker, mbCommand, requireMb, type Connected, type Tracker } from './helpers.js';

let tracker: Tracker;
let tools: Connected;

beforeAll(requireMb);

beforeEach(async () => {
  tracker = makeTracker();
  tools = await connect(new MbClient({ command: mbCommand, beadsDir: tracker.beadsDir, actor: 'test-actor' }));
});

afterEach(async () => {
  await tools.close();
  tracker.dispose();
});

const create = (title: string, extra: Record<string, unknown> = {}) => tools.ok('create_issue', { title, ...extra });

describe('the server', () => {
  it('names itself and tells the client to add notes, not replace them', async () => {
    expect(tools.client.getServerVersion()?.name).toBe(serverName);
    expect(tools.client.getInstructions()).toContain('add_note');
    expect(tools.client.getInstructions()).toContain(tracker.beadsDir);
  });

  it('offers every tool, with reads marked read-only and replace_notes marked destructive', async () => {
    const { tools: listed } = await tools.client.listTools();
    const byName = new Map(listed.map((tool) => [tool.name, tool]));
    expect([...byName.keys()].sort()).toEqual([
      'add_comment', 'add_dependency', 'add_note', 'blocked_issues', 'close_issues', 'create_issue',
      'edit_text', 'list_comments', 'list_issues', 'ready_issues', 'remove_dependency', 'reopen_issues',
      'replace_notes', 'show_issue', 'stats', 'update_issue',
    ]);
    for (const name of ['list_issues', 'ready_issues', 'blocked_issues', 'show_issue', 'stats', 'list_comments']) {
      expect(byName.get(name)?.annotations?.readOnlyHint, name).toBe(true);
    }
    expect(byName.get('replace_notes')?.annotations?.destructiveHint).toBe(true);
    expect(byName.get('add_note')?.annotations?.destructiveHint).toBe(false);
  });
});

describe('notes', () => {
  it('add_note keeps every earlier note', async () => {
    await create('Keep my notes');
    await tools.ok('add_note', { id: 'tst-1', text: '2026-12-18: first' });
    await tools.ok('add_note', { id: 'tst-1', text: '2026-12-19: second' });
    const result = await tools.ok('add_note', { id: 'tst-1', text: '2026-12-20: third' });

    expect(result).toEqual({ id: 'tst-1', notes: '2026-12-18: first\n\n2026-12-19: second\n\n2026-12-20: third' });
    expect((await tools.ok('show_issue', { id: 'tst-1' })).notes).toBe(result.notes);
  });

  it('passes text through exactly, including quotes, dollar signs, backticks and new lines', async () => {
    await create('Exact text');
    const text = 'He said "hi" $HOME `whoami` %PATH% \\n\nline two & | ; <tag>';
    expect((await tools.ok('add_note', { id: 'tst-1', text })).notes).toBe(text);
  });

  it('add_note refuses blank text', async () => {
    await create('No blank notes');
    expect(await tools.fails('add_note', { id: 'tst-1', text: '   ' })).toMatch(/too_small|at least|>=1/i);
  });

  it('replace_notes only runs with confirm_overwrite, and then replaces everything', async () => {
    await create('Rewrite');
    await tools.ok('add_note', { id: 'tst-1', text: 'old' });

    expect(await tools.fails('replace_notes', { id: 'tst-1', notes: 'new' })).toMatch(/confirm_overwrite/);
    expect(await tools.fails('replace_notes', { id: 'tst-1', notes: 'new', confirm_overwrite: false })).toMatch(/confirm_overwrite/);
    expect((await tools.ok('show_issue', { id: 'tst-1' })).notes).toBe('old');

    expect(await tools.ok('replace_notes', { id: 'tst-1', notes: 'new', confirm_overwrite: true }))
      .toEqual({ id: 'tst-1', notes: 'new' });
  });

  it('edit_text changes only the matching text, and reports a miss', async () => {
    await create('Edit', { description: 'alpha beta alpha' });

    expect(await tools.fails('edit_text', { id: 'tst-1', field: 'description', search: 'alpha', replace: 'gamma' }))
      .toMatch(/matches 2 times/);
    const issue = await tools.ok('edit_text', {
      id: 'tst-1', field: 'description', search: 'alpha', replace: 'gamma', replace_all: true,
    });
    expect(issue.description).toBe('gamma beta gamma');
    expect(await tools.fails('edit_text', { id: 'tst-1', field: 'description', search: 'missing', replace: 'x' }))
      .toMatch(/missing|not found/i);
  });
});

describe('creating and updating', () => {
  it('creates an issue with every field', async () => {
    await create('Parent');
    await create('Blocker');
    await create('Related');
    const issue = await create('Everything', {
      description: 'what', type: 'bug', priority: 1, design: 'how', acceptance: 'done when',
      labels: ['web', 'mobile'], assignee: 'pat', external_ref: 'gh-12', parent: 'tst-1',
      dependencies: [{ id: 'tst-2' }, { id: 'tst-3', type: 'related' }],
    });

    expect(issue).toMatchObject({
      title: 'Everything', description: 'what', issue_type: 'bug', priority: 1, design: 'how',
      acceptance_criteria: 'done when', assignee: 'pat', external_ref: 'gh-12', status: 'open',
    });
    expect(issue.labels).toEqual(['web', 'mobile']);
    expect(issue.dependencies).toHaveLength(3);
    expect(issue.dependencies).toEqual(expect.arrayContaining([
      { id: 'tst-1', type: 'parent-child' }, { id: 'tst-2', type: 'blocks' }, { id: 'tst-3', type: 'related' },
    ]));
  });

  it('creates an issue with only a title, using mb defaults', async () => {
    expect(await create('Minimal')).toMatchObject({ id: 'tst-1', issue_type: 'task', priority: 2, labels: [] });
  });

  it('updates only the fields given', async () => {
    await create('Before', { description: 'keep me', labels: ['old'] });
    const issue = await tools.ok('update_issue', {
      id: 'tst-1', title: 'After', design: 'd', acceptance: 'a', status: 'in_progress', priority: 0,
      assignee: 'sam', external_ref: 'gh-1', add_labels: ['new'], remove_labels: ['old'],
    });

    expect(issue).toMatchObject({
      title: 'After', description: 'keep me', design: 'd', acceptance_criteria: 'a', status: 'in_progress',
      priority: 0, assignee: 'sam', external_ref: 'gh-1', labels: ['new'],
    });
    expect((await tools.ok('update_issue', { id: 'tst-1', description: 'changed' })).description).toBe('changed');
  });

  it('clears the assignee for an empty string', async () => {
    await create('Owned', { assignee: 'sam' });
    expect((await tools.ok('update_issue', { id: 'tst-1', assignee: '' })).assignee).toBe('');
  });

  it('refuses an update with nothing to change', async () => {
    await create('Untouched');
    expect(await tools.fails('update_issue', { id: 'tst-1' })).toBe('Nothing to update: give at least one field.');
  });

  it('cannot close through update_issue', async () => {
    await create('Stay open');
    expect(await tools.fails('update_issue', { id: 'tst-1', status: 'closed' })).toMatch(/status/);
  });

  it('records the actor in mb\'s history', async () => {
    await create('Audited');
    expect(readFileSync(join(tracker.beadsDir, 'command_history.log'), 'utf8')).toContain('test-actor');
  });
});

describe('reading', () => {
  beforeEach(async () => {
    await create('Web bug', { type: 'bug', priority: 1, labels: ['web'] });
    await create('Mobile feature', { type: 'feature', priority: 3, labels: ['mobile'], assignee: 'pat' });
    await create('Blocked task', { dependencies: [{ id: 'tst-1' }] });
  });

  it('lists summaries, not whole issues', async () => {
    const all = await tools.ok('list_issues');
    expect(all).toHaveLength(3);
    expect(all.find((issue: { id: string }) => issue.id === 'tst-2')).toEqual({
      id: 'tst-2', title: 'Mobile feature', status: 'open', priority: 3, type: 'feature', assignee: 'pat', labels: ['mobile'],
    });
    expect(all.find((issue: { id: string }) => issue.id === 'tst-3').depends_on).toEqual([{ id: 'tst-1', type: 'blocks' }]);
  });

  it('applies list filters', async () => {
    const ids = async (args: Record<string, unknown>) =>
      (await tools.ok('list_issues', args)).map((issue: { id: string }) => issue.id).sort();

    expect(await ids({ type: 'bug' })).toEqual(['tst-1']);
    expect(await ids({ labels: ['mobile'] })).toEqual(['tst-2']);
    expect(await ids({ priority: [1, 3] })).toEqual(['tst-1', 'tst-2']);
    expect(await ids({ assignee: 'pat' })).toEqual(['tst-2']);
    expect(await ids({ title: 'BLOCKED' })).toEqual(['tst-3']);
    expect(await ids({ status: 'closed' })).toEqual([]);
    expect(await ids({ limit: 1 })).toHaveLength(1);
  });

  it('lists the direct children of a parent', async () => {
    await create('Child', { parent: 'tst-1' });
    const children = await tools.ok('list_issues', { parent: 'tst-1' });
    expect(children.map((issue: { title: string }) => issue.title)).toEqual(['Child']);
  });

  it('separates ready and blocked work', async () => {
    const ready = await tools.ok('ready_issues', { sort: 'priority' });
    expect(ready.map((issue: { id: string }) => issue.id)).toEqual(['tst-1', 'tst-2']);
    expect((await tools.ok('ready_issues', { labels: ['web'] })).map((issue: { id: string }) => issue.id)).toEqual(['tst-1']);
    expect((await tools.ok('blocked_issues')).map((issue: { id: string }) => issue.id)).toEqual(['tst-3']);
  });

  it('shows every field of one issue', async () => {
    const issue = await tools.ok('show_issue', { id: 'tst-3' });
    expect(issue).toMatchObject({ id: 'tst-3', title: 'Blocked task', notes: '', comments: [] });
  });

  it('reports a missing issue as a tool error', async () => {
    expect(await tools.fails('show_issue', { id: 'tst-99' })).toMatch(/tst-99/);
  });

  it('counts issues', async () => {
    expect(await tools.ok('stats')).toMatchObject({ total_issues: 3, open_issues: 3, blocked_issues: 1 });
  });
});

describe('dependencies, closing and comments', () => {
  it('adds and removes a dependency, and passes on mb\'s warning about a missing target', async () => {
    await create('A');
    await create('B');
    await tools.ok('add_dependency', { id: 'tst-2', depends_on: 'tst-1' });
    expect((await tools.ok('show_issue', { id: 'tst-2' })).dependencies).toEqual([{ id: 'tst-1', type: 'blocks' }]);

    await tools.ok('remove_dependency', { id: 'tst-2', depends_on: 'tst-1' });
    expect((await tools.ok('show_issue', { id: 'tst-2' })).dependencies).toEqual([]);

    const { warnings } = await tools.ok('add_dependency', { id: 'tst-2', depends_on: 'tst-9', type: 'related' });
    expect(warnings).toMatch(/tst-9/);
  });

  it('closes and reopens issues with reasons', async () => {
    await create('One');
    await create('Two');
    const closed = await tools.ok('close_issues', { ids: ['tst-1', 'tst-2'], reason: 'Shipped in #12' });
    expect(closed.map((issue: { status: string }) => issue.status)).toEqual(['closed', 'closed']);
    expect((await tools.ok('show_issue', { id: 'tst-1' })).close_reason ?? '').toMatch(/Shipped|^$/);

    expect((await tools.ok('reopen_issues', { ids: ['tst-1'], reason: 'Regressed' }))[0].status).toBe('open');
    expect((await tools.ok('reopen_issues', { ids: ['tst-2'] }))[0].status).toBe('open');
    expect(await tools.fails('close_issues', { ids: ['tst-1'], reason: ' ' })).toMatch(/reason/);
  });

  it('adds and lists comments', async () => {
    await create('Talk');
    const comment = await tools.ok('add_comment', { id: 'tst-1', body: 'First "comment"' });
    expect(comment).toMatchObject({ issue_id: 'tst-1', body: 'First "comment"' });
    expect((await tools.ok('list_comments', { id: 'tst-1' })).map((c: { body: string }) => c.body)).toEqual(['First "comment"']);
  });
});
