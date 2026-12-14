import type { Prisma } from "@prisma/client";
import { addMonths } from "date-fns";
import {
  InstallmentScheduleError,
  splitInstallmentBalance,
  type ScheduledInstallment,
} from "@/lib/installments";
import { startOfDayLocal, toDateKey } from "@/lib/dates";

type ExistingInstallment = ScheduledInstallment & { id: string; status: string };
type ReconciliationOptions = { allowLegacyLatePayments?: boolean };

export function planUnpaidInstallments(
  existing: ExistingInstallment[],
  schedule: ScheduledInstallment[],
  endDate: Date,
  { allowLegacyLatePayments }: ReconciliationOptions = {},
) {
  if (!existing.some((row) => row.status === "paid")) return schedule;
  const installments = [...existing].sort((a, b) => a.dueDate.getTime() - b.dueDate.getTime());

  const startDate = schedule[0]!.dueDate;
  const startKey = toDateKey(startDate);
  const endKey = toDateKey(endDate);
  for (const row of installments) {
    if (row.status !== "paid") continue;
    const key = toDateKey(row.dueDate);
    if (key < startKey || (key >= endKey && !allowLegacyLatePayments)) {
      throw new InstallmentScheduleError("لا يمكن تغيير المدة لتستبعد دفعة مدفوعة");
    }
  }

  const planned: ScheduledInstallment[] = [];
  let slotIndex = 0;
  let installmentIndex = 0;
  for (let year = 1; slotIndex < schedule.length; year += 1) {
    const nextYear = startOfDayLocal(addMonths(startDate, year * 12));
    const firstSlot = slotIndex;
    const firstInstallment = installmentIndex;
    while (slotIndex < schedule.length && schedule[slotIndex]!.dueDate < nextYear) {
      slotIndex += 1;
    }
    while (
      installmentIndex < installments.length &&
      installments[installmentIndex]!.dueDate < nextYear
    ) {
      installmentIndex += 1;
    }
    if (slotIndex === schedule.length) installmentIndex = installments.length;
    planned.push(...planContractYear(
      schedule.slice(firstSlot, slotIndex),
      installments.slice(firstInstallment, installmentIndex),
    ));
  }
  return planned;
}

function planContractYear(schedule: ScheduledInstallment[], existing: ExistingInstallment[]) {
  const paid = existing.filter((row) => row.status === "paid");
  if (paid.length === 0) return schedule;

  const dates = [...schedule];
  const unmatched: ExistingInstallment[] = [];
  for (const row of paid) {
    const key = toDateKey(row.dueDate);
    const index = dates.findIndex((slot) => toDateKey(slot.dueDate) === key);
    if (index >= 0) dates.splice(index, 1);
    else unmatched.push(row);
  }
  for (const row of unmatched) {
    const index = dates.findIndex((slot) => slot.dueDate >= row.dueDate);
    if (dates.length === 0) {
      throw new InstallmentScheduleError("عدد الدفعات أقل من الدفعات المدفوعة");
    }
    dates.splice(index === -1 ? dates.length - 1 : index, 1);
  }
  if (paid.length === existing.length) return [];

  const total = schedule.reduce((sum, row) => sum + row.amount, 0);
  const collected = paid.reduce((sum, row) => sum + row.amount, 0);
  const balance = total - collected;
  if (dates.length === 0 && balance > 0) {
    throw new InstallmentScheduleError("عدد الدفعات الجديد لا يترك دفعة للإيجار المتبقي في هذه السنة");
  }
  const scheduledBalance = dates.reduce((sum, row) => sum + row.amount, 0);
  if (balance === scheduledBalance) return dates;
  const amounts = splitInstallmentBalance(balance, dates.length);
  return dates.map((row, i) => ({ ...row, amount: amounts[i]! }));
}

export async function syncContractInstallments(
  tx: Prisma.TransactionClient,
  contractId: string,
  schedule: ScheduledInstallment[],
  endDate: Date,
  options?: ReconciliationOptions,
) {
  const existing = await tx.installment.findMany({
    where: { contractId },
    orderBy: [{ dueDate: "asc" }, { id: "asc" }],
  });
  const planned = planUnpaidInstallments(existing, schedule, endDate, options);
  const pending = existing.filter((row) => row.status !== "paid");
  for (const [i, row] of planned.entries()) {
    const old = pending[i];
    if (old) {
      await tx.installment.update({
        where: { id: old.id },
        data: { ...row, status: "pending", paidAt: null },
      });
    } else {
      await tx.installment.create({ data: { ...row, contractId } });
    }
  }
  if (pending.length > planned.length) {
    await tx.installment.deleteMany({
      where: { id: { in: pending.slice(planned.length).map((row) => row.id) } },
    });
  }
}
