import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

type HostSample = Readonly<{
  platform: string;
  arch: string;
  totalMemoryBytes: number;
  logicalCpus: number;
  oneMinuteLoad: number;
  onBattery: boolean;
  thermalState: string;
}>;

async function readMacMemoryPressure(signal: AbortSignal): Promise<string> {
  const { stdout } = await exec('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], {
    encoding: 'utf8', signal, timeout: 1500, maxBuffer: 64
  });
  return stdout.trim();
}

/** Allow one native stage beside a single GPU worker only with headroom for both process groups. */
export async function sampleOvisHostCapacity(
  host: HostSample,
  signal: AbortSignal,
  readPressure: (signal: AbortSignal) => Promise<string> = readMacMemoryPressure
): Promise<boolean> {
  // A 6 GiB inference group and a 4 GiB native stage leave at least 6 GiB for macOS and Roc.
  if (host.platform !== 'darwin' || host.arch !== 'arm64' ||
      !Number.isSafeInteger(host.totalMemoryBytes) || host.totalMemoryBytes < 16 * 1024 ** 3 ||
      !Number.isSafeInteger(host.logicalCpus) || host.logicalCpus < 4 ||
      !Number.isFinite(host.oneMinuteLoad) || host.oneMinuteLoad < 0 || host.oneMinuteLoad >= host.logicalCpus * 0.75 ||
      host.onBattery !== false || host.thermalState !== 'nominal') return false;
  signal.throwIfAborted();
  // Darwin VM_PRESSURE_NORMAL is 1. Warning, critical and unknown values serialize documents.
  return await readPressure(signal) === '1';
}
