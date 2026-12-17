// CSV as RFC 4180 describes it: comma separated, CRLF line ends, fields quoted when
// they hold a quote, a comma, a line break or edge spaces, quotes doubled inside.

/**
 * Text a spreadsheet would run as a formula: a leading = + - @ (after any spaces),
 * or a leading tab or carriage return. Names of people and locations are typed by
 * users, so "=HYPERLINK(...)" in a name must open as text, never as a formula.
 */
const FORMULA_START = /^(?:[\t\r]|\s*[=+\-@])/;

export type CsvValue = string | number | boolean | null;

/** One field. Text that could start a formula gets a leading apostrophe, which spreadsheets show as text. */
export function csvField(value: CsvValue): string {
  if (value === null) return "";
  let text = typeof value === "number" ? numberText(value) : String(value);
  if (typeof value === "string" && FORMULA_START.test(text)) text = `'${text}`;
  const needsQuotes = /[",\r\n]/.test(text) || text !== text.trim();
  return needsQuotes ? `"${text.replaceAll('"', '""')}"` : text;
}

function numberText(n: number): string {
  if (!Number.isFinite(n)) throw new RangeError("CSV numbers must be finite");
  return String(n);
}

/**
 * The whole file. It starts with a UTF-8 byte order mark because Excel reads a CSV
 * without one in the machine's legacy code page and garbles names like "Zoë".
 */
export function toCsv(rows: readonly (readonly CsvValue[])[]): string {
  return `\uFEFF${rows.map((r) => r.map(csvField).join(",")).join("\r\n")}\r\n`;
}
