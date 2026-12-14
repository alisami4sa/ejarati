import assert from "node:assert/strict";
import { test } from "node:test";
import { sumPaidThisYear, sumUnpaidThroughYearEnd } from "@/lib/payments";

test("year totals separate collected amounts from unpaid dues", () => {
  const now = new Date(2026, 6, 1, 12);
  const rows = [
    { amount: 40, status: "paid", dueDate: new Date(2025, 11, 31), paidAt: now },
    { amount: 60, status: "pending", dueDate: new Date(2026, 11, 31) },
    { amount: 80, status: "pending", dueDate: new Date(2027, 0, 1) },
  ];
  assert.equal(sumPaidThisYear(rows, now), 40);
  assert.equal(sumUnpaidThroughYearEnd(rows, now), 60);
});
