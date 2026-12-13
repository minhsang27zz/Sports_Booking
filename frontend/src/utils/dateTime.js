const vietnamTimeZone = 'Asia/Ho_Chi_Minh';
const missing = '—';
const isoDate = /^(\d{4})-(\d{2})-(\d{2})$/;
const isoTimestamp = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?$/i;
const clockTime = /^(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?$/;
const vietnamParts = new Intl.DateTimeFormat('en-GB', {
  timeZone: vietnamTimeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
});
const pad = value => String(value).padStart(2, '0');

function validCalendar({ year, month, day }) {
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthLengths = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return year > 0 && year <= 9999 && day >= 1 && day <= monthLengths[month - 1];
}

function calendarFromMatch(match) {
  if (!match) return null;
  const [, year, month, day] = match;
  const parts = { year: Number(year), month: Number(month), day: Number(day) };
  return validCalendar(parts) ? parts : null;
}

function timestampMatch(value) {
  const match = isoTimestamp.exec(value);
  if (!calendarFromMatch(match) || Number(match[4]) > 23 || Number(match[5]) > 59 || Number(match[6] || 0) > 59) {
    return null;
  }
  return match;
}

// SQL DATE values may come back as ISO timestamps with a midnight suffix.
export function calendarDateParts(value) {
  const text = value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString() : value;
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  return calendarFromMatch(isoDate.exec(trimmed) || timestampMatch(trimmed));
}

export function calendarDateKey(value) {
  return dateKey(calendarDateParts(value));
}

function dateKey(parts) {
  return parts ? `${String(parts.year).padStart(4, '0')}-${pad(parts.month)}-${pad(parts.day)}` : '';
}

// Wall time fields include native datetime-local input and SQL GETDATE() values
// serialized by the MSSQL driver without retaining the database's local zone.
export function wallDateTimeParts(value) {
  const text = value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString() : value;
  if (typeof text !== 'string') return null;
  const match = timestampMatch(text.trim());
  if (!match) return null;
  return { ...calendarFromMatch(match), hour: Number(match[4]), minute: Number(match[5]), second: Number(match[6] || 0) };
}

export function dateTimeParts(value) {
  let instant = value;
  if (typeof value === 'string') {
    const text = value.trim();
    const match = timestampMatch(text);
    if (!match) return null;
    if (!match[8]) return wallDateTimeParts(text);
    instant = new Date(text.replace(' ', 'T'));
  } else if (typeof value === 'number' && Number.isFinite(value)) {
    instant = new Date(value);
  }
  if (!(instant instanceof Date) || !Number.isFinite(instant.getTime())) return null;
  return Object.fromEntries(
    vietnamParts.formatToParts(instant).filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)])
  );
}

function displayDate(parts) {
  return parts ? `${pad(parts.day)}/${pad(parts.month)}/${pad(parts.year % 100)}` : missing;
}

export function vietnamDateKey(value = new Date()) {
  return dateKey(dateTimeParts(value));
}

export function vietnamDateTimeInput(value) {
  const parts = dateTimeParts(value);
  return parts ? `${dateKey(parts)}T${displayTime(parts)}` : '';
}

function displayTime(parts) {
  return parts ? `${pad(parts.hour)}:${pad(parts.minute)}` : missing;
}

function displayDateTime(parts) {
  return parts ? `${displayDate(parts)} ${displayTime(parts)}` : missing;
}

export function formatDateOnly(value) {
  return displayDate(calendarDateParts(value));
}

export function formatDate(value) {
  return typeof value === 'string' && isoDate.test(value.trim())
    ? formatDateOnly(value) : displayDate(dateTimeParts(value));
}

export function formatDateTime(value) {
  return displayDateTime(dateTimeParts(value));
}

export function formatWallDateTime(value) {
  return displayDateTime(wallDateTimeParts(value));
}

export function formatTime(value) {
  if (typeof value === 'string') {
    const time = value.trim();
    if (clockTime.test(time)) {
      const [hour, minute] = time.split(':');
      return `${pad(hour)}:${minute}`;
    }
    if (/^1970-01-01[T ]/.test(time)) return displayTime(wallDateTimeParts(time));
  }
  return displayTime(dateTimeParts(value));
}

export function formatTimeRange(value, end) {
  if (end === undefined && typeof value === 'string') {
    const range = value.trim().match(/^(\d{1,2}:\d{2}(?::\d{2})?)\s*[-–—]\s*(\d{1,2}:\d{2}(?::\d{2})?)$/);
    if (range) return formatTimeRange(range[1], range[2]);
  }
  const startLabel = formatTime(value);
  const endLabel = formatTime(end);
  return startLabel !== missing && endLabel !== missing ? `${startLabel}–${endLabel}`
    : startLabel !== missing ? startLabel : endLabel;
}

export function formatBookingDateTime(date, start, end) {
  const dateLabel = formatDateOnly(date);
  const timeLabel = formatTimeRange(start, end);
  return [dateLabel, timeLabel].filter(value => value !== missing).join(' ') || missing;
}

export function formatMatchSchedule(match, now = Date.now()) {
  const [range, legacyDate] = (match.play_time || '').split(' • ');
  const legacyParts = legacyDate?.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  const fallbackDate = legacyDate === 'Hôm nay' ? vietnamDateKey(now)
    : legacyDate === 'Ngày mai' ? vietnamDateKey(now + 86_400_000)
    : legacyParts ? `${legacyParts[3]}-${legacyParts[2]}-${legacyParts[1]}` : '';
  return formatBookingDateTime(match.match_date || fallbackDate, range || match.match_time || match.timeSlot);
}
