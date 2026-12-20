import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { MbError, type MbClient, type MbResult } from './mb.js';

export const serverName = 'minibeads';
export const serverVersion = '0.1.0';

const id = z.string().min(1).describe('Issue ID, for example cozy-318');
const ids = z.array(z.string().min(1)).min(1).describe('One or more issue IDs');
const issueType = z.enum(['bug', 'feature', 'task', 'epic', 'chore']);
const priority = z.number().int().min(0).max(4).describe('0 is highest, 4 is lowest');
const openStatus = z.enum(['open', 'in_progress', 'blocked']).describe('Use close_issues to close an issue');
const dependencyType = z.enum(['blocks', 'related', 'parent-child', 'discovered-from']);
const textField = z.enum(['title', 'description', 'design', 'notes', 'acceptance']);

/** Filters shared by list_issues and ready_issues. */
const filters = {
  priority: z.array(priority).optional().describe('Only these priorities'),
  type: issueType.optional(),
  labels: z.array(z.string().min(1)).optional().describe('Only issues that have every one of these labels'),
  assignee: z.string().optional(),
  title: z.string().optional().describe('Only titles containing this text (any case)'),
  parent: z.string().optional().describe('Only direct children of this issue'),
  limit: z.number().int().positive().optional(),
};

type Filters = { [K in keyof typeof filters]?: z.infer<(typeof filters)[K]> };

interface Issue {
  id: string;
  title: string;
  status: string;
  priority: number;
  issue_type: string;
  assignee?: string;
  labels?: string[];
  dependencies?: { id: string; type: string }[];
  dependents?: { id: string; type: string }[];
  [key: string]: unknown;
}

/** Creates the MCP server with every minibeads tool registered against `mb`. */
export function createServer(mb: MbClient): McpServer {
  const server = new McpServer(
    { name: serverName, version: serverVersion },
    {
      instructions:
        `Issue tracker at ${mb.beadsDir}. Record progress with add_note, which appends and never `
        + 'removes earlier notes. replace_notes rewrites all of an issue\'s notes and is only for '
        + 'deliberate rewrites. Lists return a summary of each issue; use show_issue for everything.',
    },
  );

  const read = { readOnlyHint: true, openWorldHint: false } as const;
  const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;

  server.registerTool('list_issues', {
    title: 'List issues',
    description: 'Lists issues, one summary line of fields each. Filters combine.',
    inputSchema: { status: z.enum(['open', 'in_progress', 'blocked', 'closed']).optional(), ...filters },
    annotations: read,
  }, (args) => call(async () => summarize(await mb.json<Issue[]>([
    'list', ...filterArgs(args), ...(args.status ? ['--status', args.status] : []),
  ]))));

  server.registerTool('ready_issues', {
    title: 'Ready issues',
    description: 'Open issues with nothing blocking them, in the order mb suggests working on them.',
    inputSchema: { ...filters, sort: z.enum(['priority', 'oldest', 'hybrid', 'random']).optional() },
    annotations: read,
  }, (args) => call(async () => summarize(await mb.json<Issue[]>([
    'ready', ...filterArgs(args), ...(args.sort ? ['--sort', args.sort] : []),
  ]))));

  server.registerTool('blocked_issues', {
    title: 'Blocked issues',
    description: 'Issues waiting on another issue.',
    annotations: read,
  }, () => call(async () => summarize(await mb.json<Issue[]>(['blocked']))));

  server.registerTool('show_issue', {
    title: 'Show an issue',
    description: 'Every field of one issue: description, design, notes, acceptance criteria, comments and dependencies.',
    inputSchema: { id },
    annotations: read,
  }, ({ id }) => call(async () => single(await mb.json<Issue[]>(['show', id]))));

  server.registerTool('stats', {
    title: 'Tracker statistics',
    description: 'Counts of issues by status, and the average lead time.',
    annotations: read,
  }, () => call(() => mb.json(['stats'])));

  server.registerTool('create_issue', {
    title: 'Create an issue',
    description: 'Creates an issue and returns it with its new ID.',
    inputSchema: {
      title: z.string().min(1),
      description: z.string().optional(),
      type: issueType.optional().describe('Default: task'),
      priority: priority.optional().describe('Default: 2'),
      design: z.string().optional(),
      acceptance: z.string().optional().describe('Acceptance criteria'),
      labels: z.array(z.string().min(1)).optional(),
      assignee: z.string().optional(),
      external_ref: z.string().optional().describe('For example a GitHub issue or PR'),
      parent: z.string().optional().describe('Makes the new issue a child of this one'),
      dependencies: z.array(z.object({ id: z.string().min(1), type: dependencyType.default('blocks') })).optional()
        .describe('Issues the new one depends on'),
    },
    annotations: write,
  }, (args) => call(async () => {
    const cli = ['create', '--title', args.title];
    pushIf(cli, '--description', args.description);
    pushIf(cli, '--issue-type', args.type);
    pushIf(cli, '--priority', args.priority);
    pushIf(cli, '--design', args.design);
    pushIf(cli, '--acceptance', args.acceptance);
    pushIf(cli, '--assignee', args.assignee);
    pushIf(cli, '--external-ref', args.external_ref);
    pushIf(cli, '--parent', args.parent);
    for (const label of args.labels ?? []) cli.push('--label', label);
    if (args.dependencies?.length) {
      cli.push('--deps', args.dependencies.map((dep) => `${dep.type}:${dep.id}`).join(','));
    }
    return mb.json(cli);
  }));

  server.registerTool('update_issue', {
    title: 'Update an issue',
    description: 'Sets the given fields and leaves the rest alone. Description, design and acceptance are '
      + 'replaced whole; to change part of one, use edit_text. Notes are not set here: use add_note.',
    inputSchema: {
      id,
      title: z.string().min(1).optional(),
      description: z.string().optional(),
      design: z.string().optional(),
      acceptance: z.string().optional(),
      status: openStatus.optional(),
      priority: priority.optional(),
      assignee: z.string().optional().describe('An empty string clears the assignee'),
      external_ref: z.string().optional(),
      add_labels: z.array(z.string().min(1)).optional(),
      remove_labels: z.array(z.string().min(1)).optional(),
    },
    annotations: write,
  }, (args) => call(async () => {
    const cli = ['update', args.id];
    pushIf(cli, '--title', args.title);
    pushIf(cli, '--description', args.description);
    pushIf(cli, '--design', args.design);
    pushIf(cli, '--acceptance', args.acceptance);
    pushIf(cli, '--status', args.status);
    pushIf(cli, '--priority', args.priority);
    if (args.assignee === '') cli.push('--unassign');
    else pushIf(cli, '--assignee', args.assignee);
    pushIf(cli, '--external-ref', args.external_ref);
    for (const label of args.add_labels ?? []) cli.push('--add-label', label);
    for (const label of args.remove_labels ?? []) cli.push('--remove-label', label);
    if (cli.length === 2) {
      throw new MbError('Nothing to update: give at least one field.', cli, null);
    }
    return single(await mb.json<Issue[]>(cli));
  }));

  server.registerTool('add_note', {
    title: 'Add a note',
    description: 'Appends a paragraph to an issue\'s notes. Earlier notes are kept. Start the text with '
      + 'the date, for example "2026-12-20: ...".',
    inputSchema: { id, text: z.string().trim().min(1) },
    annotations: write,
  }, ({ id, text }) => call(async () => notesOf(single(await mb.json<Issue[]>([
    'update', id, '--field', 'notes', '--append', text,
  ])))));

  server.registerTool('edit_text', {
    title: 'Edit part of a field',
    description: 'Replaces an exact piece of text in one field, leaving the rest of the field as it is. '
      + 'Fails if the text isn\'t found, or is found more than once without replace_all.',
    inputSchema: {
      id,
      field: textField,
      search: z.string().min(1),
      replace: z.string(),
      replace_all: z.boolean().optional(),
    },
    annotations: write,
  }, (args) => call(async () => single(await mb.json<Issue[]>([
    'update', args.id, '--field', args.field, '--search', args.search, '--replace', args.replace,
    ...(args.replace_all ? ['--replace-all'] : []),
  ]))));

  server.registerTool('replace_notes', {
    title: 'Replace all notes',
    description: 'Rewrites an issue\'s notes entirely; every earlier note is lost unless it is in `notes`. '
      + 'For progress updates use add_note instead.',
    inputSchema: {
      id,
      notes: z.string(),
      confirm_overwrite: z.literal(true).describe('Must be true: confirms that all existing notes are replaced'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, ({ id, notes }) => call(async () => notesOf(single(await mb.json<Issue[]>(['update', id, '--notes', notes])))));

  server.registerTool('add_dependency', {
    title: 'Add a dependency',
    description: 'Records that `id` depends on `depends_on`. With type blocks, `id` stays blocked until `depends_on` closes.',
    inputSchema: { id, depends_on: z.string().min(1), type: dependencyType.default('blocks') },
    annotations: write,
  }, (args) => call(() => mb.json(['dep', 'add', args.id, args.depends_on, '--type', args.type])));

  server.registerTool('remove_dependency', {
    title: 'Remove a dependency',
    description: 'Removes the dependency of `id` on `depends_on`.',
    inputSchema: { id, depends_on: z.string().min(1) },
    annotations: write,
  }, (args) => call(() => mb.json(['dep', 'remove', args.id, args.depends_on])));

  server.registerTool('close_issues', {
    title: 'Close issues',
    description: 'Closes issues with a reason: what was done, how it was checked, anything left.',
    inputSchema: { ids, reason: z.string().trim().min(1) },
    annotations: write,
  }, ({ ids, reason }) => call(async () => summarize(await mb.json<Issue[]>(['close', ...ids, '--reason', reason]))));

  server.registerTool('reopen_issues', {
    title: 'Reopen issues',
    description: 'Reopens closed issues.',
    inputSchema: { ids, reason: z.string().optional() },
    annotations: write,
  }, ({ ids, reason }) => call(async () => summarize(await mb.json<Issue[]>([
    'reopen', ...ids, ...(reason ? ['--reason', reason] : []),
  ]))));

  server.registerTool('add_comment', {
    title: 'Add a comment',
    description: 'Adds a comment to an issue.',
    inputSchema: { id, body: z.string().trim().min(1) },
    annotations: write,
  }, ({ id, body }) => call(() => mb.json(['comments', 'add', id, '--body', body])));

  server.registerTool('list_comments', {
    title: 'List comments',
    description: 'Every comment on an issue, oldest first.',
    inputSchema: { id },
    annotations: read,
  }, ({ id }) => call(() => mb.json(['comments', 'list', id])));

  return server;
}

function filterArgs(args: Filters): string[] {
  const cli: string[] = [];
  if (args.priority?.length) cli.push('--priority', args.priority.join(','));
  pushIf(cli, '--type', args.type);
  for (const label of args.labels ?? []) cli.push('--label', label);
  pushIf(cli, '--assignee', args.assignee);
  pushIf(cli, '--title', args.title);
  pushIf(cli, '--parent', args.parent);
  pushIf(cli, '--limit', args.limit);
  return cli;
}

function pushIf(cli: string[], flag: string, value: string | number | undefined): void {
  if (value !== undefined) cli.push(flag, String(value));
}

/** mb answers commands about one issue with a one-element list. */
function single(result: MbResult<Issue[]>): MbResult<Issue> {
  const issue = result.data?.[0];
  if (!issue) {
    throw new MbError('mb returned no issue.', [], 0);
  }
  return { data: issue, warnings: result.warnings };
}

function summarize(result: MbResult<Issue[]>): MbResult<unknown> {
  return {
    data: (result.data ?? []).map((issue) => ({
      id: issue.id,
      title: issue.title,
      status: issue.status,
      priority: issue.priority,
      type: issue.issue_type,
      ...(issue.assignee ? { assignee: issue.assignee } : {}),
      ...(issue.labels?.length ? { labels: issue.labels } : {}),
      ...(issue.dependencies?.length ? { depends_on: issue.dependencies } : {}),
    })),
    warnings: result.warnings,
  };
}

function notesOf(result: MbResult<Issue>): MbResult<unknown> {
  return { data: { id: result.data.id, notes: result.data.notes }, warnings: result.warnings };
}

async function call(action: () => Promise<MbResult<unknown>>): Promise<CallToolResult> {
  try {
    const { data, warnings } = await action();
    const text = JSON.stringify(data, null, 2);
    return { content: [{ type: 'text', text: warnings ? `${text}\n\nmb warnings:\n${warnings}` : text }] };
  } catch (error) {
    if (error instanceof MbError) {
      return { isError: true, content: [{ type: 'text', text: error.message }] };
    }
    throw error;
  }
}
