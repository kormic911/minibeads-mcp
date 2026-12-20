import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ConfigError, resolveOptions, usage } from './config.js';
import { MbClient } from './mb.js';
import { createServer } from './server.js';

export interface Io {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

/** Starts the server. Returns the exit code for problems found before it starts. */
export async function main(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
  io: Io,
  transport: () => Transport,
): Promise<number> {
  if (argv.includes('--help') || argv.includes('-h')) {
    io.stdout(`${usage}\n`);
    return 0;
  }
  try {
    const server = createServer(new MbClient(resolveOptions(argv, env, cwd)));
    await server.connect(transport());
    return 0;
  } catch (error) {
    if (error instanceof ConfigError) {
      // stdout belongs to the MCP protocol; problems go to stderr.
      io.stderr(`minibeads-mcp: ${error.message}\n`);
      return 2;
    }
    throw error;
  }
}
