import { bookableDates, SHIFTS, type Shift } from './pickup-create-api';
import { vietnamToday } from './pickup-list-api';

export type PickupSlot = { date: string; shift: Shift };

// Mirror pickup-request-input.ts (FEAT-PUP-01 D3). The API closes at window_end <= now.
const END_HOUR: Record<Shift, number> = { MORNING: 12, AFTERNOON: 17, EVENING: 21 };
const HOUR_MS = 3_600_000;
const VIETNAM_OFFSET = 7 * HOUR_MS;

export function pickupSchedule(now: Date, preferred?: PickupSlot | null) {
  const today = vietnamToday(now);
  const shiftsAt = (date: string) => {
    const midnight = Date.parse(`${date}T00:00:00Z`) - VIETNAM_OFFSET;
    return SHIFTS.filter((shift) => midnight + END_HOUR[shift] * HOUR_MS > now.getTime());
  };
  const dates = bookableDates(today).filter((date) => shiftsAt(date).length !== 0);
  const date = preferred && dates.includes(preferred.date) ? preferred.date : (dates[0] ?? today);
  const shifts = shiftsAt(date);
  const shift =
    preferred && date === preferred.date && shifts.includes(preferred.shift)
      ? preferred.shift
      : (shifts[0] ?? 'MORNING');

  return { today, dates, shifts, slot: { date, shift } };
}
