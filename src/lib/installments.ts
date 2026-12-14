import { addMonths, differenceInCalendarDays } from "date-fns";
import { parseDateInput, toDateKey } from "@/lib/dates";

export type ScheduledInstallment = { dueDate: Date; amount: number };

export class InstallmentScheduleError extends Error {}

export function buildInstallmentSchedule(
  startDate: Date,
  endDate: Date,
  annualRent: number,
  installmentsPerYear: number,
): ScheduledInstallment[] {
  const start = parseDateInput(toDateKey(startDate));
  const end = parseDateInput(toDateKey(endDate));
  const interval = 12 / installmentsPerYear;
  if (end <= start || ![1, 2, 3, 4, 12].includes(installmentsPerYear)) {
    throw new InstallmentScheduleError("مدة العقد أو عدد الدفعات غير صالح");
  }

  const rows: ScheduledInstallment[] = [];
  for (let year = 0; ; year += 1) {
    const yearStart = addMonths(start, year * 12);
    if (yearStart >= end) break;
    const anniversary = addMonths(start, (year + 1) * 12);
    const yearEnd = end < anniversary ? end : anniversary;
    const dates: Date[] = [];
    for (let i = 0; i < installmentsPerYear; i += 1) {
      const date = addMonths(start, year * 12 + i * interval);
      if (date >= yearEnd) break;
      dates.push(date);
    }
    const total = Math.round(
      annualRent *
        (differenceInCalendarDays(yearEnd, yearStart) /
          differenceInCalendarDays(anniversary, yearStart)),
    );
    const amounts = splitInstallmentBalance(total, dates.length);
    rows.push(...dates.map((dueDate, i) => ({ dueDate, amount: amounts[i]! })));
  }
  return rows;
}

export function splitInstallmentBalance(total: number, count: number) {
  if (count === 0 && total === 0) return [];
  if (count === 0 || total < count) {
    throw new InstallmentScheduleError("المبلغ المتبقي لا يتوافق مع عدد الدفعات");
  }
  const base = Math.floor(total / count);
  if (total - base * (count - 1) > 2_147_483_647) {
    throw new InstallmentScheduleError("مبلغ الدفعة كبير جداً");
  }
  return Array.from({ length: count }, (_, i) =>
    i === count - 1 ? total - base * (count - 1) : base,
  );
}
