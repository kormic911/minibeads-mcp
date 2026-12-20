import { execFile } from 'node:child_process';

/** How to reach one minibeads tracker through the mb command line. */
export interface MbOptions {
  /** The mb executable: a path, or a name found on PATH. */
  command: string;
  /** The tracker's directory (the `.minibeads` folder). */
  beadsDir: string;
  /** Recorded as the actor in mb's audit trail, when set. */
  actor?: string;
  /** Milliseconds before a call is abandoned. */
  timeoutMs?: number;
}

/** mb exited with an error. The message is mb's own explanation. */
export class MbError extends Error {
  constructor(
    message: string,
    readonly args: readonly string[],
    readonly exitCode: number | null,
  ) {
    super(message);
    this.name = 'MbError';
  }
}

export type Runner = (
  command: string,
  args: readonly string[],
  timeoutMs: number,
) => Promise<{ stdout: string; stderr: string; exitCode: number | null; failed: boolean }>;

/** Runs mb directly, never through a shell, so arguments reach it exactly as given. */
export const execRunner: Runner = (command, args, timeoutMs) =>
  new Promise((resolve) => {
    execFile(
      command,
      [...args],
      { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, windowsHide: true, encoding: 'utf8' },
      (error, stdout, stderr) => {
        // A non-zero exit carries a numeric code; a spawn failure (no such file) carries a string.
        const code: unknown = error?.code;
        resolve({
          stdout,
          stderr: stderr || error?.message || '',
          exitCode: typeof code === 'number' ? code : error ? null : 0,
          failed: error !== null,
        });
      },
    );
  });

export interface MbResult<T> {
  data: T;
  warnings: string;
}

export class MbClient {
  constructor(
    private readonly options: MbOptions,
    private readonly runner: Runner = execRunner,
  ) {}

  get beadsDir(): string {
    return this.options.beadsDir;
  }

  /**
   * Runs one mb command against the tracker and returns its parsed JSON output, with any
   * warnings mb printed (for example a dependency on an issue that doesn't exist yet).
   */
  async json<T = unknown>(args: readonly string[]): Promise<MbResult<T>> {
    const { output, warnings } = await this.run([...args, '--json']);
    if (output.trim() === '') {
      return { data: null as T, warnings };
    }
    try {
      return { data: JSON.parse(output) as T, warnings };
    } catch {
      throw new MbError(`mb returned output that isn't JSON: ${output.slice(0, 200)}`, args, 0);
    }
  }

  /** Runs one mb command against the tracker and returns its text output and warnings. */
  async run(args: readonly string[]): Promise<{ output: string; warnings: string }> {
    const full = ['--mb-beads-dir', this.options.beadsDir];
    if (this.options.actor) {
      full.push('--actor', this.options.actor);
    }
    full.push(...args);
    const result = await this.runner(this.options.command, full, this.options.timeoutMs ?? 30_000);
    if (result.failed) {
      const message = cleanError(result.stderr) || cleanError(result.stdout) || `mb exited with code ${result.exitCode}`;
      throw new MbError(message, args, result.exitCode);
    }
    return { output: result.stdout, warnings: result.stderr.trim() };
  }
}

function cleanError(text: string): string {
  return text.replace(/^Error:\s*/m, '').trim();
}
