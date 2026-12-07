// Is this address one a server should not fetch from on a caller's behalf? A leaf module (Node
// built-ins only) so the mail audit and the pinned fetch can share the check without pulling in
// the SEO audit. Moved unchanged from src/discover_audit.js, which still re-exports it.

/** Four IPv4 bytes from a dotted quad, or null. */
function v4Bytes(s) {
  const m = String(s).match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const b = m.slice(1).map(Number);
  return b.every((x) => x <= 255) ? b : null;
}

/** Sixteen IPv6 bytes (with `::` and a dotted IPv4 tail expanded), or null. */
function v6Bytes(s) {
  let t = String(s).split("%")[0];
  const tail = t.match(/:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (tail) {
    const q = v4Bytes(tail[1]);
    if (!q) return null;
    t = `${t.slice(0, -tail[1].length)}${((q[0] << 8) | q[1]).toString(16)}:${((q[2] << 8) | q[3]).toString(16)}`;
  }
  const halves = t.split("::");
  if (halves.length > 2) return null;
  const part = (h) => (h ? h.split(":") : []);
  const head = part(halves[0]);
  const rest = halves.length === 2 ? part(halves[1]) : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const groups = [...head, ...Array(fill).fill("0"), ...rest];
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.flatMap((g) => {
    const n = Number.parseInt(g, 16);
    return [n >> 8, n & 255];
  });
}

/** IPv4 space that is not the public internet. */
/** @param {number[]} q */
const privateV4 = ([a, b]) =>
  a === 0 || // this network
  a === 10 ||
  a === 127 ||
  (a === 100 && b >= 64 && b <= 127) || // shared (carrier-grade NAT)
  (a === 169 && b === 254) || // link-local, cloud metadata
  (a === 172 && b >= 16 && b <= 31) ||
  (a === 192 && b === 168) ||
  (a === 192 && b === 0) || // IETF protocol assignments and TEST-NET-1
  (a === 198 && (b === 18 || b === 19)) || // benchmarking
  a >= 224; // multicast, reserved, broadcast

/**
 * True for loopback, private, link-local, shared, multicast and reserved addresses, IPv4 or
 * IPv6, including an IPv4 address carried inside IPv6 (mapped, compatible, NAT64, 6to4), so
 * `[::ffff:a9fe:a9fe]` is caught as 169.254.169.254.
 */
export function isPrivateAddress(ip) {
  const a = String(ip)
    .replace(/^\[|\]$/g, "")
    .toLowerCase();
  const v4 = v4Bytes(a);
  if (v4) return privateV4(v4);
  const b = v6Bytes(a);
  if (!b) return true; // not an address we can read: never treat it as public
  const zeros = (n) => b.slice(0, n).every((x) => x === 0);
  const tail = b.slice(12);
  if (zeros(10) && b[10] === 0xff && b[11] === 0xff) return privateV4(tail); // ::ffff:0:0/96
  if (zeros(12)) return privateV4(tail); // ::/96 compatible, also :: and ::1
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) {
    if (zeros(0) && b.slice(4, 12).every((x) => x === 0)) return privateV4(tail); // 64:ff9b::/96
    return true; // 64:ff9b:1::/48, local-use NAT64
  }
  if (b[0] === 0x20 && b[1] === 0x02) return privateV4(b.slice(2, 6)); // 2002::/16, 6to4
  return (
    (b[0] & 0xfe) === 0xfc || // fc00::/7 unique local
    (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) || // fe80::/10 link-local
    (b[0] === 0xfe && (b[1] & 0xc0) === 0xc0) || // fec0::/10 site-local (deprecated)
    b[0] === 0xff // multicast
  );
}
