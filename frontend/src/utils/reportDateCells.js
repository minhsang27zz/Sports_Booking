import { calendarDateParts, formatDateOnly, formatWallDateTime, wallDateTimeParts } from './dateTime.js';

export function reportDateCell(value, { excel = false, timestamp = false } = {}) {
  const display = timestamp ? formatWallDateTime : formatDateOnly;
  if (!excel) return display(value);

  const parts = timestamp ? wallDateTimeParts(value) : calendarDateParts(value);
  if (!parts) return '—';
  const days = (Date.UTC(parts.year, parts.month - 1, parts.day) - Date.UTC(1899, 11, 30)) / 86_400_000;
  // Excel reserves a serial for 29 February 1900.
  const serial = days < 61 ? days - 1 : days;
  if (serial < 1) return '—';
  const fraction = timestamp ? (parts.hour * 3600 + parts.minute * 60 + parts.second) / 86_400 : 0;
  return { t: 'n', v: serial + fraction, z: timestamp ? 'dd/mm/yy hh:mm' : 'dd/mm/yy' };
}
