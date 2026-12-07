// Untrusted text (model output, report fields, peer messages) made safe to print or store:
// printable characters only, capped. A leaf with no imports, so a module that only cleans text
// does not load the model loop (src/loop.js) it came from.

const MAX_TEXT = 20000;

/** Printable text only, capped: model output never reaches the terminal or a file raw. */
export function cleanText(s, max = MAX_TEXT) {
  let out = "";
  for (const ch of String(s ?? "")) {
    const c = ch.codePointAt(0) ?? 0;
    if (c === 9 || c === 10 || (c >= 32 && (c < 127 || c > 159))) {
      // Bidi controls, zero-width and invisible characters, line/paragraph separators, tags.
      if (
        (c >= 0x200b && c <= 0x200f) ||
        (c >= 0x2028 && c <= 0x202e) ||
        (c >= 0x2060 && c <= 0x2069) ||
        c === 0x061c ||
        c === 0xfeff ||
        (c >= 0xe0000 && c <= 0xe007f)
      )
        continue;
      out += ch;
    }
  }
  return out.length > max ? `${out.slice(0, max)}\n[cut at ${max} characters]` : out;
}
