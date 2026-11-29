// The dashboard's app icon as PNG, drawn in code so the package ships no binary: a dark rounded
// square with the brand's square-and-diamond mark in its accent colour. Browsers want 192 and
// 512 px PNG icons in a web app manifest before they offer to install the page as an app.
import { deflateSync } from "node:zlib";

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** Encode RGBA pixels (row-major, 4 bytes each) as a PNG. */
export function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const BG = [0x1d, 0x1c, 0x1a];
const ACCENT = [0xf8, 0xb1, 0x7d];

/** The app icon at `size` px, as a PNG buffer. Full-bleed background, so it is maskable. */
export function appIconPng(size) {
  const px = Buffer.alloc(size * size * 4);
  const c = (size - 1) / 2;
  const stroke = Math.max(2, size * 0.035);
  const square = size * 0.3; // half-width of the inner square
  const diamond = size * 0.42; // half-diagonal of the diamond
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const dx = Math.abs(x - c);
      const dy = Math.abs(y - c);
      const onSquare = Math.abs(Math.max(dx, dy) - square) <= stroke / 2;
      const onDiamond = Math.abs(dx + dy - diamond) <= stroke * 0.7;
      const [r, g, b] = onSquare || onDiamond ? ACCENT : BG;
      const i = (y * size + x) * 4;
      px[i] = r;
      px[i + 1] = g;
      px[i + 2] = b;
      px[i + 3] = 255;
    }
  return encodePng(size, size, px);
}

/** The web app manifest for `forge dash`. A stable `id` keeps the installed app's identity. */
export function dashManifest(name) {
  return {
    id: "/",
    name: `${name} dashboard`,
    short_name: name,
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#1d1c1a",
    theme_color: "#1d1c1a",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any maskable" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
    ],
  };
}
