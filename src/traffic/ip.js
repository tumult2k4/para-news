// Address arithmetic: parsing, private ranges, truncation and CIDR matching. IPv4 and IPv6.
import net from 'node:net';

/** Bytes of an IPv4/IPv6 address, or null. IPv4-mapped IPv6 comes back as IPv4. */
export function ipBytes(ip) {
  if (net.isIPv4(ip)) return ip.split('.').map(Number);
  if (!net.isIPv6(ip)) return null;
  let text = ip.split('%')[0];
  const v4 = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (v4) {
    const [a, b, c, d] = v4[2].split('.').map(Number);
    text = `${v4[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [left, right] = text.split('::');
  const head = left ? left.split(':') : [];
  const tail = right ? right.split(':') : [];
  const groups = text.includes('::') ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail] : head;
  const bytes = groups.flatMap((g) => [parseInt(g, 16) >> 8, parseInt(g, 16) & 255]);
  if (bytes.slice(0, 10).every((b) => !b) && bytes[10] === 255 && bytes[11] === 255) return bytes.slice(12);
  return bytes;
}

export const isPrivate = (ip) => {
  const b = ipBytes(ip);
  if (!b) return true;
  if (b.length === 4) return b[0] === 10 || b[0] === 127 || b[0] === 0 || (b[0] === 172 && b[1] >= 16 && b[1] < 32) || (b[0] === 192 && b[1] === 168) || (b[0] === 169 && b[1] === 254) || (b[0] === 100 && b[1] >= 64 && b[1] < 128);
  return b.slice(0, 15).every((x) => !x) || (b[0] & 0xfe) === 0xfc || (b[0] === 0xfe && (b[1] & 0xc0) === 0x80);
};

/** Shorten an address so it no longer points at one connection: IPv4 /24, IPv6 /48. */
export function truncateIp(ip) {
  const b = ipBytes(ip);
  if (!b) return '';
  if (b.length === 4) return `${b[0]}.${b[1]}.${b[2]}.0`;
  return `${[0, 2, 4].map((i) => ((b[i] << 8) | b[i + 1]).toString(16)).join(':')}::`;
}

/** One household or server: the address itself for IPv4, the /64 for IPv6, where everybody has billions of addresses. */
export function networkOf(ip) {
  const b = ipBytes(ip);
  if (!b || b.length === 4) return String(ip);
  return `${[0, 2, 4, 6].map((i) => ((b[i] << 8) | b[i + 1]).toString(16)).join(':')}::/64`;
}

/** Compile CIDR strings into a matcher. */
export function cidrMatcher(cidrs) {
  const nets = [];
  for (const cidr of cidrs) {
    const [addr, bits] = String(cidr).split('/');
    const b = ipBytes(addr);
    if (b) nets.push({ b, bits: bits === undefined ? b.length * 8 : Number(bits) });
  }
  return (ip) => {
    const a = ipBytes(ip);
    return Boolean(a) && nets.some(({ b, bits }) => {
      if (b.length !== a.length) return false;
      const full = bits >> 3;
      for (let i = 0; i < full; i++) if (a[i] !== b[i]) return false;
      const rest = bits & 7;
      return !rest || (a[full] ^ b[full]) >> (8 - rest) === 0;
    });
  };
}
