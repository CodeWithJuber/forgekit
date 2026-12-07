// RFC 4180 CSV, read without a dependency: quoted fields, doubled quotes, line breaks inside
// quotes, CRLF and a leading BOM. A leaf with no imports, shared by the search-metrics import
// (discover_metrics.js) and the funnel reader of the experiment command.

/** Row cursor used while scanning: the cells of one row and the 1-based line it started on. */
/** @typedef {{ cells: string[], line: number }} ScanRow */

/**
 * The rows of RFC 4180 CSV text, each with the 1-based line it starts on (`firstLine` is the
 * number of the text's first line). Blank lines are dropped.
 * @param {string} text
 * @returns {ScanRow[]}
 */
export function csvRows(text, firstLine = 1) {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  /** @type {ScanRow[]} */
  const out = [];
  /** @type {string[]} */
  let cells = [];
  let field = "";
  let quoted = false;
  let sawQuote = false;
  let line = firstLine;
  let rowLine = firstLine;
  let quoteLine = firstLine;
  const endField = () => {
    cells.push(field);
    field = "";
  };
  const endRow = () => {
    endField();
    // A row of one empty cell is a blank line, unless that cell was written as "".
    if (!(cells.length === 1 && cells[0] === "" && !sawQuote)) out.push({ cells, line: rowLine });
    cells = [];
    sawQuote = false;
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else {
        if (c === "\n") line++;
        field += c;
      }
    } else if (c === '"' && field === "") {
      quoted = true;
      sawQuote = true;
      quoteLine = line;
    } else if (c === ",") endField();
    else if (c === "\r" || c === "\n") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      endRow();
      line++;
      rowLine = line;
    } else field += c;
  }
  if (quoted) throw new Error(`unterminated quote opened on line ${quoteLine}`);
  if (field !== "" || cells.length || sawQuote) endRow();
  return out;
}

/**
 * RFC 4180 CSV: quoted fields, doubled quotes, line breaks inside quotes, CRLF, a leading BOM.
 * Blank lines are dropped.
 * @param {string} text
 * @returns {string[][]}
 */
export function parseCsv(text) {
  return csvRows(text).map((r) => r.cells);
}
