/**
 * A small RFC 4180 CSV reader for LinkedIn's Connections.csv (C9). No dependency: the format is
 * small and fixed, and the parser is the trust boundary for a file anyone could hand the bot, so it
 * is short enough to read in one sitting and is bounded in every dimension.
 *
 * Handles quoted fields with commas, newlines and doubled quotes (""), CRLF or LF, and a UTF-8 BOM.
 * Never throws on bad input: an unterminated quote ends the file and is reported, not fatal.
 */

export interface CsvLimits {
  /** Records beyond this are not read; LinkedIn allows 30,000 connections. */
  maxRecords: number;
  /** Characters in one field. Longer fields are cut (and the record flagged). */
  maxField: number;
  /** Fields in one record. */
  maxFields: number;
}

export const DEFAULT_LIMITS: CsvLimits = { maxRecords: 35_000, maxField: 1_000, maxFields: 32 };

export interface CsvRecord {
  /** 1-based line where the record starts, for error messages. */
  line: number;
  fields: string[];
  /** A field hit maxField, or the record had more than maxFields fields. */
  truncated: boolean;
}

export interface CsvResult {
  records: CsvRecord[];
  /** The line of a quote that was never closed; that record is dropped. */
  unterminatedAt: number | null;
  /** More than maxRecords records: the rest were not read. */
  tooManyRecords: boolean;
}

export function parseCsv(input: string, limits: CsvLimits = DEFAULT_LIMITS): CsvResult {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const records: CsvRecord[] = [];
  let fields: string[] = [];
  let field = "";
  let truncated = false;
  let inQuotes = false;
  let line = 1;
  let recordLine = 1;
  let quoteLine = 0;

  const pushField = (): void => {
    if (fields.length < limits.maxFields) fields.push(field);
    else truncated = true;
    field = "";
  };
  const append = (ch: string): void => {
    if (field.length < limits.maxField) field += ch;
    else truncated = true;
  };
  const pushRecord = (): boolean => {
    pushField();
    // A blank line is not a record.
    if (!(fields.length === 1 && fields[0] === "")) records.push({ line: recordLine, fields, truncated });
    fields = [];
    truncated = false;
    return records.length < limits.maxRecords;
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (inQuotes) {
      if (ch === '"') {
        if (text.charAt(i + 1) === '"') {
          append('"');
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        if (ch === "\n") line++;
        append(ch);
      }
      continue;
    }
    if (ch === '"' && field === "") {
      inQuotes = true;
      quoteLine = line;
    } else if (ch === ",") {
      pushField();
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text.charAt(i + 1) === "\n") i++;
      if (!pushRecord()) return { records, unterminatedAt: null, tooManyRecords: i + 1 < text.length };
      line++;
      recordLine = line;
    } else {
      // A stray quote inside an unquoted field is kept as text, as most readers do.
      append(ch);
    }
  }
  if (inQuotes) return { records, unterminatedAt: quoteLine, tooManyRecords: false };
  if (field !== "" || fields.length > 0) pushRecord();
  return { records, unterminatedAt: null, tooManyRecords: false };
}
