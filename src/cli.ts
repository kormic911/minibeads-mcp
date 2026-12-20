#!/usr/bin/env node
// Process entry point only; everything it calls is in index.ts.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { main } from './index.js';

const code = await main(
  process.argv.slice(2),
  process.env,
  process.cwd(),
  { stdout: (text) => process.stdout.write(text), stderr: (text) => process.stderr.write(text) },
  () => new StdioServerTransport(),
);
if (code !== 0) process.exitCode = code;
