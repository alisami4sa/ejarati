import type { Prisma } from "@prisma/client";
import { startOfDayLocal, startOfYearLocal, endOfYearLocal } from "@/lib/dates";

type InstallmentLike = {
  amount: number;
  status: string;
  dueDate: Date;
};

export function collectedThisYearFilter(now = new Date()): Prisma.InstallmentWhereInput {
  const range = { gte: startOfYearLocal(now), lte: endOfYearLocal(now) };
  return {
    status: "paid",
    OR: [{ paidAt: range }, { paidAt: null, dueDate: range }],
  };
}

/**
 * Unpaid rent still expected through Dec 31 of this year
 * (includes overdue dues from this year + upcoming dues before year-end).
 */
export function sumUnpaidThroughYearEnd(
  installments: InstallmentLike[],
  now = new Date(),
) {
  const from = startOfYearLocal(now);
  const to = endOfYearLocal(now);
  return installments.reduce((sum, inst) => {
    if (inst.status === "paid") return sum;
    const due = startOfDayLocal(inst.dueDate);
    if (due >= from && due <= to) return sum + inst.amount;
    return sum;
  }, 0);
}
