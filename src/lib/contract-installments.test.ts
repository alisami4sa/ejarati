import assert from "node:assert/strict";
import { test } from "node:test";
import { planUnpaidInstallments, syncContractInstallments } from "@/lib/contract-installments";
import { nextContractTerm, parseDateInput, toDateKey } from "@/lib/dates";
import { buildInstallmentSchedule, InstallmentScheduleError } from "@/lib/installments";

const date = parseDateInput;
const sum = (rows: { amount: number }[]) => rows.reduce((total, row) => total + row.amount, 0);

test("strict calendar inputs reject invalid dates", () => {
  for (const input of ["2026-02-29", "2026-02-31", "2026-13-01", "2026-10-00"]) {
    assert.throws(() => date(input));
  }
  assert.equal(toDateKey(date("2028-02-29")), "2028-02-29");
});

test("annual cadence and amount repeat across a multi-year lease", () => {
  const start = date("2026-01-31");
  const end = date("2028-01-31");
  const schedule = buildInstallmentSchedule(start, end, 1001, 4);
  assert.deepEqual(schedule.map((row) => toDateKey(row.dueDate)), [
    "2026-01-31", "2026-04-30", "2026-07-31", "2026-10-31",
    "2027-01-31", "2027-04-30", "2027-07-31", "2027-10-31",
  ]);
  assert.equal(sum(schedule), 2002);
  const term = nextContractTerm(start, end);
  assert.equal(sum(buildInstallmentSchedule(term.startDate, term.endDate, 1001, 4)), 2002);
});

test("short terms accrue prorated rent, with no due dates on or after the end", () => {
  const rows = buildInstallmentSchedule(date("2026-01-01"), date("2026-03-01"), 3650, 12);
  assert.deepEqual(rows.map((row) => toDateKey(row.dueDate)), ["2026-01-01", "2026-02-01"]);
  assert.equal(sum(rows), 590);
  assert.throws(() => buildInstallmentSchedule(date("2026-01-01"), date("2027-01-01"), 2, 4), InstallmentScheduleError);
});

test("only unpaid rows are rewritten and the paid balance remains intact", async () => {
  const start = date("2026-01-01");
  const end = date("2027-01-01");
  const paid = { id: "paid", status: "paid", dueDate: start, amount: 450 };
  const pending = { id: "pending", status: "pending", dueDate: date("2026-04-01"), amount: 550 };
  const schedule = buildInstallmentSchedule(start, end, 1200, 2);
  const updated: { where: { id: string }; data: { amount: number; dueDate: Date } }[] = [];
  const tx = { installment: {
    findMany: async () => [paid, pending],
    update: async (args: (typeof updated)[number]) => { updated.push(args); },
  } } as unknown as Parameters<typeof syncContractInstallments>[0];
  await syncContractInstallments(tx, "contract", schedule, end);
  assert.equal(updated.length, 1);
  assert.equal(updated[0]?.where.id, "pending");
  assert.equal(updated[0]?.data.amount, 750);
  assert.equal(toDateKey(updated[0]!.data.dueDate), "2026-07-01");

  const onePayment = buildInstallmentSchedule(start, end, 1200, 1);
  assert.throws(() => planUnpaidInstallments([paid, { ...pending, status: "paid" }], onePayment, end), InstallmentScheduleError);
});

test("changing the frequency does not move a paid installment's balance between contract years", () => {
  const start = date("2026-04-01");
  const end = date("2028-04-01");
  const quarterly = buildInstallmentSchedule(start, end, 1200, 4);
  const existing = quarterly.map((row, i) => ({
    ...row,
    id: String(i),
    status: i === 0 ? "paid" : "pending",
  }));
  const twiceYearly = buildInstallmentSchedule(start, end, 1200, 2);
  const remaining = planUnpaidInstallments(existing, twiceYearly, end);
  assert.deepEqual(remaining.map((row) => [toDateKey(row.dueDate), row.amount]), [
    ["2026-10-01", 900],
    ["2027-04-01", 600],
    ["2027-10-01", 600],
  ]);
});

test("rent-only edits credit legacy paid installments dated on or after the unchanged end", () => {
  const start = date("2026-01-01");
  const end = date("2026-04-01");
  const schedule = buildInstallmentSchedule(start, end, 4800, 12);
  for (const legacyDate of [end, date("2026-07-01")]) {
    const paid = { id: "paid", status: "paid", dueDate: legacyDate, amount: 200 };
    const pending = { id: "pending", status: "pending", dueDate: start, amount: 200 };
    const remaining = planUnpaidInstallments([paid, pending], schedule, end, {
      allowLegacyLatePayments: true,
    });
    assert.deepEqual(remaining.map((row) => [toDateKey(row.dueDate), row.amount]), [
      ["2026-01-01", 492],
      ["2026-02-01", 492],
    ]);
    assert.equal(sum(remaining) + paid.amount, sum(schedule));
    assert.throws(() => planUnpaidInstallments([paid], schedule, end), InstallmentScheduleError);
  }
});

test("an annual rent increase leaves fully paid years unchanged", () => {
  const start = date("2026-04-01");
  const end = date("2028-04-01");
  const existing = buildInstallmentSchedule(start, end, 1200, 1).map((row, i) => ({
    ...row,
    id: String(i),
    status: i === 0 ? "paid" : "pending",
  }));
  const updated = buildInstallmentSchedule(start, end, 1500, 1);
  assert.deepEqual(planUnpaidInstallments(existing, updated, end), [
    { dueDate: date("2027-04-01"), amount: 1500 },
  ]);
});

test("rejects a cadence that leaves no place to bill a partially paid year", async () => {
  const start = date("2026-04-01");
  const end = date("2028-04-01");
  const existing = buildInstallmentSchedule(start, end, 1200, 4).map((row, i) => ({
    ...row,
    id: String(i),
    status: i === 0 ? "paid" : "pending",
  }));
  const annual = buildInstallmentSchedule(start, end, 1200, 1);
  const tx = { installment: {
    findMany: async () => existing,
    update: async () => assert.fail("must not rewrite installments"),
    create: async () => assert.fail("must not create installments"),
    deleteMany: async () => assert.fail("must not delete unpaid installments"),
  } } as unknown as Parameters<typeof syncContractInstallments>[0];
  await assert.rejects(syncContractInstallments(tx, "contract", annual, end), {
    message: "عدد الدفعات الجديد لا يترك دفعة للإيجار المتبقي في هذه السنة",
  });
});
