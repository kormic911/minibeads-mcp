# minibeads-mcp

An [MCP](https://modelcontextprotocol.io) server for minibeads issue trackers. It lets an assistant such as Claude Code list, read, create and update issues in a repository's `.minibeads` folder.

The server does no file handling of its own. Every tool runs the `mb` command line, so issue files are always written by `mb` itself. Arguments go to `mb` directly, never through a shell, so text with quotes, `$`, backticks or new lines arrives exactly as written.

## Notes are never overwritten by accident

`mb update --notes` replaces an issue's notes. Calling it for each progress update quietly deletes the history. This server keeps the two apart:

- `add_note` appends a paragraph and keeps every earlier note. It is the only notes tool in normal use.
- `replace_notes` rewrites all notes. It refuses to run unless `confirm_overwrite` is `true`, and is marked destructive so clients can ask before using it.

## Requirements

- Node.js 20 or later
- `mb` (tested with 0.25.0)

## Setup

```sh
git clone https://github.com/kormic911/minibeads-mcp.git
cd minibeads-mcp
npm ci
npm run build
```

Then register it with your MCP client. For Claude Code, in a project that has a `.minibeads` folder:

```sh
claude mcp add minibeads -- node /path/to/minibeads-mcp/dist/cli.js
```

Or in the project's `.mcp.json`:

```json
{
  "mcpServers": {
    "minibeads": {
      "command": "node",
      "args": ["/path/to/minibeads-mcp/dist/cli.js"],
      "env": { "MB_PATH": "/path/to/mb" }
    }
  }
}
```

## Options

| Argument | Environment variable | Default |
| --- | --- | --- |
| `--beads-dir <dir>` | `MINIBEADS_DIR` | The nearest `.minibeads` folder at or above the working directory |
| `--mb <path>` | `MB_PATH` | `mb` on `PATH` |
| `--actor <name>` | `MB_ACTOR` | None (mb records its own default) |
| `--timeout <ms>` | `MB_TIMEOUT_MS` | 30000 |

Arguments take precedence over environment variables. Problems with the options are reported on stderr with exit code 2.

## Tools

| Tool | What it does |
| --- | --- |
| `list_issues` | Lists issue summaries. Filters: status, priority, type, labels, assignee, title text, parent, limit |
| `ready_issues` | Open issues with nothing blocking them, with a sort order |
| `blocked_issues` | Issues waiting on another issue |
| `show_issue` | Every field of one issue, including notes, comments and dependencies |
| `stats` | Counts by status and average lead time |
| `create_issue` | Creates an issue with any of its fields, labels, parent and dependencies |
| `update_issue` | Sets the given fields and leaves the rest alone (not notes, and not closing) |
| `add_note` | Appends to an issue's notes |
| `edit_text` | Replaces an exact piece of text in one field |
| `replace_notes` | Rewrites all notes; needs `confirm_overwrite: true` |
| `add_dependency` / `remove_dependency` | Links issues: blocks, related, parent-child or discovered-from |
| `close_issues` / `reopen_issues` | Closes or reopens issues, with a reason |
| `add_comment` / `list_comments` | Comments on an issue |

Lists return a short summary of each issue so large trackers stay readable; `show_issue` returns everything. Results are mb's own JSON. Warnings mb prints, such as a dependency on an issue that doesn't exist yet, are passed along after the result. When mb refuses a command, the tool returns mb's message as an error.

## Development

```sh
MB_PATH=/path/to/mb npm run verify
```

`verify` type-checks, runs the tests with coverage and builds. The tests use the real `mb` against throwaway trackers, and one test runs the built server as its own process over stdio. Coverage must stay at 100% for statements, branches, functions and lines. `src/cli.ts` only connects the process to `main()`; that process test covers it.

## License

MIT. See [LICENSE](LICENSE).
