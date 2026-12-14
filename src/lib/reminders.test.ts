import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildReminderEmailHtml,
  deliverRentReminders,
  riyadhReminderWindow,
  type UpcomingRentReminder,
} from "@/lib/reminders";

const item: UpcomingRentReminder = {
  installmentId: "due",
  amount: 300,
  dueDate: new Date("2026-12-11T21:00:00.000Z"),
  daysUntilDue: 10,
  buildingName: "العمارة <A> & B",
  flatNumber: "1",
  tenantName: "مستأجر",
  tenantMobile: "0500000000",
  contractRemaining: "شهر",
  contractEndDate: new Date("2027-01-01T12:00:00.000Z"),
  ownerId: "owner-a",
  ownerEmail: "owner@example.test",
};

test("the due window rolls over at midnight in Riyadh", () => {
  const before = riyadhReminderWindow(new Date("2026-12-01T20:59:59.999Z"), 10);
  const after = riyadhReminderWindow(new Date("2026-12-01T21:00:00.000Z"), 10);
  assert.equal(before.key, "2026-12-11");
  assert.equal(after.key, "2026-12-12");
  assert.equal(after.start.toISOString(), "2026-12-11T21:00:00.000Z");
  assert.equal(after.end.toISOString(), "2026-12-12T21:00:00.000Z");
});

test("reminder templates treat property details as plain text", () => {
  const html = buildReminderEmailHtml(item.ownerEmail, [item], 10);
  assert.match(html, /العمارة &lt;A&gt; &amp; B/);
  assert.match(html, /2026-12-12/);
  assert.doesNotMatch(html, /<A>/);
});

test("delivery reuses one provider idempotency key per owner and due date", async () => {
  const keys: string[] = [];
  const rows = [item, { ...item, installmentId: "due-2" }, { ...item, ownerId: "owner-b" }];
  const key = "2026-12-12";
  const send: Parameters<typeof deliverRentReminders>[3] = async (_, options) => {
    keys.push(options.idempotencyKey);
    if (options.idempotencyKey.endsWith("owner-b")) throw new Error("offline");
    return { error: null };
  };
  const expected = { scanned: 3, emailsSent: 1, skippedNoMail: false, failed: 1 };
  assert.deepEqual(await deliverRentReminders(rows, key, 10, send), expected);
  assert.deepEqual(await deliverRentReminders(rows, key, 10, send), expected);
  assert.deepEqual(keys, [
    "rent-reminders/2026-12-12/owner-a", "rent-reminders/2026-12-12/owner-b",
    "rent-reminders/2026-12-12/owner-a", "rent-reminders/2026-12-12/owner-b",
  ]);
});
