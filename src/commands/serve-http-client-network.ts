/**
 * The key of a caller for the owner sign-in limits (ActVox fork-only). express-rate-limit 7 counts each full IPv6
 * address separately, and one connection has at least 2^64 of them. This counts an IPv6 caller by its /56 network, as
 * express-rate-limit 8 does, and an IPv4 caller by its address.
 */
import { isIP } from 'node:net';

export function clientNetwork(address: string | undefined): string {
  const ip = (address ?? '').replace(/%.*$/, '').toLowerCase();
  if (isIP(ip) !== 6) return ip || 'unknown';
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (mapped) return mapped[1]!;
  // A dotted IPv4 tail fills the last two groups, which the /56 does not contain.
  const [head = '', tail] = ip.replace(/\d+\.\d+\.\d+\.\d+$/, '0:0').split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  const [a, b, c, d] = groups.slice(0, 4).map(group => parseInt(group, 16));
  return `${[a!, b!, c!, d! & 0xff00].map(group => group.toString(16)).join(':')}::/56`;
}
