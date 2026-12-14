import { addDays, addYears, differenceInCalendarDays, format } from "date-fns";

/** Parse yyyy-MM-dd as a local calendar date (noon) — avoids UTC day-shift. */
export function parseDateInput(value: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) throw new Error("تاريخ غير صالح");
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const date = new Date(0);
  date.setHours(12, 0, 0, 0);
  date.setFullYear(y, m - 1, d);
  if (y < 1 || date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) {
    throw new Error("تاريخ غير صالح");
  }
  return date;
}

export function startOfDayLocal(date: Date) {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  return start;
}

export function endOfYearLocal(date = new Date()) {
  return new Date(date.getFullYear(), 11, 31, 23, 59, 59, 999);
}

export function startOfYearLocal(date = new Date()) {
  return new Date(date.getFullYear(), 0, 1, 0, 0, 0, 0);
}

export function toDateKey(date: Date) {
  return format(startOfDayLocal(date), "yyyy-MM-dd");
}

/** Next term after renewal: same length, starting on the previous end date. */
export function nextContractTerm(startDate: Date, endDate: Date) {
  const start = startOfDayLocal(startDate);
  start.setHours(12, 0, 0, 0);
  const end = startOfDayLocal(endDate);
  end.setHours(12, 0, 0, 0);

  const newStart = new Date(end);
  for (const years of [1, 2, 3, 4, 5]) {
    if (toDateKey(addYears(start, years)) === toDateKey(end)) {
      return { startDate: newStart, endDate: addYears(newStart, years) };
    }
  }

  const days = differenceInCalendarDays(end, start);
  return {
    startDate: newStart,
    endDate: addDays(newStart, Math.max(days, 1)),
  };
}
