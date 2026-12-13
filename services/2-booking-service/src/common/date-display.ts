const MISSING_DATE = '—';
const VIETNAM_DATE = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Ho_Chi_Minh',
  day: '2-digit',
  month: '2-digit',
  year: '2-digit',
});

const SQL_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d{1,7})?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/;
const SQL_TIME = /^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d{1,7})?)?$/;

function sqlParts(value: unknown) {
  const text = value instanceof Date && Number.isFinite(value.getTime())
    ? value.toISOString()
    : typeof value === 'string' ? value.trim() : '';
  const match = SQL_DATE.exec(text);
  if (!match) return null;
  const [, year, month, day, hour, minute, second] = match;
  const calendar = new Date(0);
  calendar.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
  if (Number(year) < 1 || calendar.getUTCFullYear() !== Number(year) || calendar.getUTCMonth() + 1 !== Number(month)
      || calendar.getUTCDate() !== Number(day)) return null;
  return { calendar, year, month, day, hour, minute, second };
}

export function displayCalendarDate(value: unknown): string {
  const parts = sqlParts(value);
  return parts ? `${parts.day}/${parts.month}/${parts.year.slice(-2)}` : MISSING_DATE;
}

export function displayVietnamDate(value: Date): string {
  return Number.isFinite(value.getTime()) ? VIETNAM_DATE.format(value) : MISSING_DATE;
}

// SQL Server DATETIME2 written with GETDATE() keeps the local wall clock.
// The mssql driver encodes those parts in a Date with a Z suffix.
export function displaySqlDateTime(value: unknown): string {
  const parts = sqlParts(value);
  if (!parts?.hour || !parts.minute) return MISSING_DATE;
  return `${parts.day}/${parts.month}/${parts.year.slice(-2)} ${parts.hour}:${parts.minute}`;
}

export function displaySqlTime(value: unknown): string {
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return value.toISOString().slice(11, 16);
  }
  const match = typeof value === 'string' ? SQL_TIME.exec(value.trim()) : null;
  return match ? `${match[1].padStart(2, '0')}:${match[2]}` : MISSING_DATE;
}

export function excelSqlDate(value: unknown, includeTime: boolean): number | null {
  const parts = sqlParts(value);
  if (!parts || (includeTime && !parts.hour)) return null;
  const excelEpoch = Date.UTC(1899, 11, 30);
  const serial = (parts.calendar.getTime() - excelEpoch) / 86_400_000;
  // Account for Excel's reserved 1900-02-29 serial.
  const excelDate = serial < 61 ? serial - 1 : serial;
  const seconds = includeTime
    ? Number(parts.hour) * 3600 + Number(parts.minute) * 60 + Number(parts.second ?? 0)
    : 0;
  return excelDate + seconds / 86_400;
}
