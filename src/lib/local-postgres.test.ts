import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";

const testUrl = process.env.EJARATI_TEST_DATABASE_URL;

test("local Postgres preserves closed lease collections, enforces lease uniqueness and consumes OTP once", {
  skip: !testUrl && "Set EJARATI_TEST_DATABASE_URL to a migrated local test database",
}, async () => {
  const url = new URL(testUrl!);
  assert.ok(["postgresql:", "postgres:"].includes(url.protocol));
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname));
  process.env.DATABASE_URL = testUrl;
  process.env.DIRECT_URL = testUrl;
  process.env.AUTH_SECRET ??= randomBytes(32).toString("hex");

  const { prisma } = await import("@/lib/prisma");
  const { getBuildingDetail, getDashboardData, getFlatDetail } = await import("@/lib/queries");
  const { issueOtpChallenge, verifyOtpCode } = await import("@/lib/otp");
  const email = `${randomUUID()}@example.test`;
  const blockedEmail = `${randomUUID()}@example.test`;
  try {
    const issued = await Promise.all([issueOtpChallenge(email), issueOtpChallenge(email)]);
    assert.equal(issued.filter(Boolean).length, 1);
    const challenge = issued.find((entry) => entry !== null)!;
    const checks = await Promise.all([verifyOtpCode(email, challenge.code), verifyOtpCode(email, challenge.code)]);
    assert.equal(checks.filter((entry) => "ok" in entry && entry.ok).length, 1);
    assert.equal(await issueOtpChallenge(email), null);

    const blocked = await issueOtpChallenge(blockedEmail);
    assert.ok(blocked);
    const wrong = blocked.code === "000000" ? "000001" : "000000";
    await Promise.all(Array.from({ length: 5 }, () => verifyOtpCode(blockedEmail, wrong)));
    assert.ok("error" in await verifyOtpCode(blockedEmail, blocked.code));

    const owner = await prisma.user.findUniqueOrThrow({ where: { email } });
    const building = await prisma.building.create({ data: { ownerId: owner.id, name: "Test building" } });
    const flat = await prisma.flat.create({ data: { buildingId: building.id, flatNumber: "1" } });
    const tenant = await prisma.tenant.create({
      data: { ownerId: owner.id, name: "Test tenant", mobile: "0500000000" },
    });
    const now = new Date();
    const year = now.getFullYear();
    const dueDate = new Date(year, 0, 1, 12);
    const lease = {
      flatId: flat.id,
      tenantId: tenant.id,
      contractNumber: "10000000001",
      startDate: new Date(year - 1, 0, 1, 12),
      endDate: new Date(year + 1, 0, 1, 12),
      rentAmount: 1200,
      installmentCount: 2,
    };
    const contract = await prisma.contract.create({
      data: {
        ...lease,
        installments: { create: [
          { amount: 500, status: "paid", dueDate, paidAt: now },
          { amount: 700, status: "pending", dueDate },
        ] },
      },
    });
    await assert.rejects(prisma.contract.create({ data: lease }), { code: "P2002" });
    const open = await getDashboardData(owner.id);
    assert.equal(open.paidYtd, 500);
    assert.equal(open.unpaidToYearEnd, 700);
    await prisma.contract.update({ where: { id: contract.id }, data: { status: "inactive" } });
    const closed = await getDashboardData(owner.id);
    assert.equal(closed.paidYtd, 500);
    assert.equal(closed.unpaidToYearEnd, 0);
    assert.equal((await getBuildingDetail(building.id, owner.id))?.paidYtd, 500);
    const history = await getFlatDetail(flat.id, owner.id);
    assert.equal(history?.contracts[0]?.status, "inactive");
    assert.equal(history?.contracts[0]?.installments.find((row) => row.status !== "paid")?.amount, 700);
  } finally {
    await prisma.emailOtp.deleteMany({ where: { email: { in: [email, blockedEmail] } } });
    await prisma.user.deleteMany({ where: { email: { in: [email, blockedEmail] } } });
    await prisma.$disconnect();
  }
});
