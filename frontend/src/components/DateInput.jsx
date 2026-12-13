import { CalendarDays, Clock } from 'lucide-react';
import { formatDateOnly, formatTime, formatWallDateTime } from '../utils/dateTime';
import './DateInput.css';

export default function DateInput({ type = 'date', value, onClick, onKeyDown, className = '', ...inputProps }) {
  const label = type === 'time' ? formatTime(value)
    : type === 'datetime-local' ? formatWallDateTime(value) : formatDateOnly(value);
  const Icon = type === 'time' ? Clock : CalendarDays;

  function openPicker(event) {
    if (event.defaultPrevented) return;
    try {
      if (event.currentTarget.showPicker) {
        event.currentTarget.showPicker();
        event.preventDefault();
      }
    } catch {
      // The native picker and keyboard controls remain available.
    }
  }

  return (
    <span className={`sporty-date-input ${className}`}>
      <input
        {...inputProps}
        type={type}
        value={value}
        className="sporty-date-input-native"
        onClick={event => { onClick?.(event); openPicker(event); }}
        onKeyDown={event => {
          onKeyDown?.(event);
          if (event.key === ' ' || (event.altKey && event.key === 'ArrowDown')) openPicker(event);
        }}
      />
      <span className="sporty-date-input-label" aria-hidden="true">{label}</span>
      <Icon className="sporty-date-input-icon" size={14} aria-hidden="true" />
    </span>
  );
}
