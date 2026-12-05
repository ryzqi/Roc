import {isIP} from 'node:net';

const blockedIPv4Ranges = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]
] as const;

function ipv4Number(address: string): number {
  return address.split('.').reduce((value, part) => value * 256 + Number(part), 0) >>> 0;
}

function ipv6Words(address: string): number[] | null {
  let normalized = address.toLowerCase();
  const dotted = /(?:^|:)(\d+\.\d+\.\d+\.\d+)$/u.exec(normalized);
  if (dotted !== null) {
    const value = ipv4Number(dotted[1]!);
    normalized = normalized.slice(0, -dotted[1]!.length) + `${(value >>> 16).toString(16)}:${(value & 0xffff).toString(16)}`;
  }
  const halves = normalized.split('::');
  const parseHalf = (part: string): number[] => part === '' ? [] : part.split(':').map(word => Number.parseInt(word, 16));
  const left = parseHalf(halves[0]!);
  const right = parseHalf(halves[1] ?? '');
  const missing = 8 - left.length - right.length;
  if (halves.length > 2 || (halves.length === 1 ? missing !== 0 : missing < 1)) return null;
  return [...left, ...Array.from({length: missing}, () => 0), ...right];
}

/** The common, conservative policy for numeric DNS answers used by public HTTP readers. */
export function isPublicNetworkAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const value = ipv4Number(address);
    return !blockedIPv4Ranges.some(([base, bits]) => {
      const mask = (0xffffffff << (32 - bits)) >>> 0;
      return (value & mask) === (ipv4Number(base) & mask);
    });
  }
  // Scoped addresses are not public targets. Global unicast also excludes every
  // IPv4-mapped/compatible address, even when its embedded IPv4 would be public.
  if (family !== 6 || address.includes('%')) return false;
  const words = ipv6Words(address);
  if (words === null) return false;
  const first = words[0]!, second = words[1]!;
  return (first & 0xe000) === 0x2000 &&
    !(first === 0x2001 && (second < 0x0200 || second === 0x0db8)) &&
    first !== 0x2002 && !(first === 0x3fff && second < 0x1000);
}
