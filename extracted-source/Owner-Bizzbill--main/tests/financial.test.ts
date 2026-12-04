import { describe, expect, it } from 'vitest';
import { addCalendarDays } from '../src/engines/financial';

describe('subscription calendar date arithmetic', () => {
  it('adds days to an IST calendar date without changing the date by UTC offset', () => {
    expect(addCalendarDays('2026-12-04', 14)).toBe('2026-12-18');
    expect(addCalendarDays('2026-12-04', 30)).toBe('2027-01-03');
  });

  it('supports negative adjustments and month/year boundaries', () => {
    expect(addCalendarDays('2027-01-01', -1)).toBe('2026-12-31');
    expect(addCalendarDays('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('handles leap years', () => {
    expect(addCalendarDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addCalendarDays('2028-02-29', 1)).toBe('2028-03-01');
  });

  it('rejects malformed dates and fractional day counts', () => {
    expect(() => addCalendarDays('04-12-2026', 1)).toThrow();
    expect(() => addCalendarDays('2026-12-04', 1.5)).toThrow();
  });
});
