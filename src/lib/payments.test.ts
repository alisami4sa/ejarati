import assert from "node:assert/strict";
import { test } from "node:test";
import { collectedThisYearFilter, sumUnpaidThroughYearEnd } from "@/lib/payments";

test("year totals separate collected amounts from unpaid dues", () => {
  const now = new Date(2026, 6, 1, 12);
  const rows = [
    { amount: 40, status: "paid", dueDate: new Date(2025, 11, 31), paidAt: now },
    { amount: 60, status: "pending", dueDate: new Date(2026, 11, 31) },
    { amount: 80, status: "pending", dueDate: new Date(2027, 0, 1) },
  ];
  const from = new Date(2026, 0, 1);
  const to = new Date(2026, 11, 31, 23, 59, 59, 999);
  assert.deepEqual(collectedThisYearFilter(now), {
    status: "paid",
    OR: [
      { paidAt: { gte: from, lte: to } },
      { paidAt: null, dueDate: { gte: from, lte: to } },
    ],
  });
  assert.equal(sumUnpaidThroughYearEnd(rows, now), 60);
});
