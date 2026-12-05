import { createWriteStream, mkdirSync, rmSync, type WriteStream } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { ShellExecutionResult } from '../../shared/types';
import { redact } from './deep-agent/redaction';

type ArtifactResult = Pick<ShellExecutionResult, 'teePath' | 'artifactError'>;

/** Auxiliary output capture: failures never change the command's exit status. */
export class ShellOutputArtifact {
  private readonly path: string;
  private stream: WriteStream | null = null;
  private closed: Promise<void> = Promise.resolve();
  private completion: Promise<ArtifactResult> | null = null;
  private error: string | undefined;
  private bytes = 0;
  private readonly limit = 1024 * 1024;
  truncated = false;

  constructor(directory: string) {
    this.path = join(directory, `shell-${Date.now()}-${randomUUID()}.log`);
    try {
      mkdirSync(directory, { recursive: true });
      const stream = createWriteStream(this.path, { encoding: 'utf8' });
      this.stream = stream;
      // Listen immediately, including for asynchronous open/write/close errors.
      stream.on('error', error => { this.error ??= describeShellArtifactError(error); });
      this.closed = new Promise(resolve => stream.once('close', resolve));
    } catch (error) {
      this.error = describeShellArtifactError(error);
    }
  }

  append(source: 'STDOUT' | 'STDERR', chunk: Buffer | string): void {
    if (this.stream === null || this.error !== undefined || this.truncated || this.completion !== null) return;
    const output = Buffer.concat([Buffer.from(`${source}\n`), Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
    const slice = output.subarray(0, this.limit - this.bytes);
    try {
      this.stream.write(slice);
      this.bytes += slice.length;
      this.truncated = slice.length < output.length;
    } catch (error) {
      this.error = describeShellArtifactError(error);
      this.stream.destroy();
    }
  }

  finish(keep: boolean): Promise<ArtifactResult> {
    this.completion ??= this.finishOnce(keep);
    return this.completion;
  }

  private async finishOnce(keep: boolean): Promise<ArtifactResult> {
    try {
      this.stream?.end();
    } catch (error) {
      this.error ??= describeShellArtifactError(error);
      this.stream?.destroy();
    }
    // `finish` alone precedes closing the file and can miss a final I/O error.
    await this.closed;
    if (!keep || this.error !== undefined) {
      try { rmSync(this.path, { force: true }); }
      catch (error) { this.error ??= describeShellArtifactError(error); }
    }
    if (this.error !== undefined) return { artifactError: this.error };
    return keep ? { teePath: this.path } : {};
  }
}

export function describeShellArtifactError(error: unknown): string {
  return redact(`shell_artifact_failed: ${error instanceof Error ? error.message : String(error)}`).slice(0, 512);
}
