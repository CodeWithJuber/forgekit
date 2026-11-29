// forge sheet — export a forgekit dataset as CSV (RFC 4180) or TSV for Claude Sheets, Google
// Sheets or Excel. A text cell that starts with = + - @ or a tab/CR is prefixed with ' so a
// spreadsheet never runs it as a formula (CSV injection); numbers stay numbers.

const FORMULA_START = /^[=+\-@\t\r]/;

/** Columns in first-seen order across every row. */
export function columnsOf(rows) {
  const cols = [];
  for (const r of rows) for (const k of Object.keys(r)) if (!cols.includes(k)) cols.push(k);
  return cols;
}

function cell(value, format) {
  if (value === null || value === undefined) return "";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  let s = typeof value === "object" ? JSON.stringify(value) : String(value);
  if (FORMULA_START.test(s)) s = `'${s}`;
  if (format === "tsv") return s.replace(/[\t\r\n]+/g, " ");
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * Rows as delimited text with a header line. CSV lines end in CRLF, as RFC 4180 asks.
 * @param {Record<string, any>[]} rows
 * @param {{format?: "csv"|"tsv"}} [opts]
 */
export function toDelimited(rows, { format = "csv" } = {}) {
  const cols = columnsOf(rows);
  if (!cols.length) return "";
  const sep = format === "tsv" ? "\t" : ",";
  const eol = format === "tsv" ? "\n" : "\r\n";
  const lines = [cols.map((c) => cell(c, format)).join(sep)];
  for (const r of rows) lines.push(cols.map((c) => cell(r[c], format)).join(sep));
  return lines.join(eol) + eol;
}
