// JSON with comments and trailing commas, the dialect of tsconfig.json and of editor and agent
// settings files. A leaf: it imports nothing, so a module that only reads such a file does not
// load the import graph (src/scope.js) it used to live in.

/**
 * JSON with comments and trailing commas (tsconfig's dialect) → a value. String-aware:
 * `"**\/*.ts"` in an `include` array holds a `/*` … `*\/` pair that is NOT a comment (a
 * regex stripper deletes the `"@/*"` key sitting between two of them).
 * @param {string} text
 * @returns {any} throws SyntaxError like JSON.parse on anything else malformed
 */
export function parseJsonc(text) {
  let out = "";
  const n = text.length;
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < n; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < n && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i + 1 < n && text[i + 1] !== "\n") i++;
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? n : end + 1;
      out += " ";
    } else if (c === ",") {
      // A trailing comma: the next significant character closes the container. Comments
      // were not yet stripped from the lookahead, so skip them here too.
      let j = i + 1;
      for (;;) {
        while (j < n && /\s/.test(text[j])) j++;
        if (text[j] === "/" && text[j + 1] === "/") while (j < n && text[j] !== "\n") j++;
        else if (text[j] === "/" && text[j + 1] === "*") {
          const end = text.indexOf("*/", j + 2);
          j = end < 0 ? n : end + 2;
        } else break;
      }
      if (text[j] !== "}" && text[j] !== "]") out += c;
    } else out += c;
  }
  return JSON.parse(out);
}
