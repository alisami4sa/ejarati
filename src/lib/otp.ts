import type { Prisma } from "@prisma/client";
import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { getMailFrom, getResendClient } from "@/lib/mail";
import { prisma } from "@/lib/prisma";

const OTP_TTL_MS = 10 * 60 * 1000;
const RESEND_DELAY_MS = 60 * 1000;
const MAX_ATTEMPTS = 5;

function hashOtp(email: string, code: string) {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET is not set");
  return createHash("sha256").update(`${email}:${code}:${secret}`).digest("hex");
}

function normalizeEmail(raw: string) {
  return raw.trim().toLowerCase();
}

async function lockEmail(tx: Prisma.TransactionClient, email: string) {
  await tx.$queryRaw`
    SELECT 1::int FROM pg_advisory_xact_lock(hashtextextended(${email}, 0::bigint))
  `;
}

type OtpChallenge = { id: string; code: string };

export async function issueOtpChallenge(email: string): Promise<OtpChallenge | null> {
  return prisma.$transaction(async (tx) => {
    await lockEmail(tx, email);
    const now = new Date();
    const recent = await tx.emailOtp.findFirst({
      where: { email, createdAt: { gt: new Date(now.getTime() - RESEND_DELAY_MS) } },
      select: { id: true },
    });
    if (recent) return null;

    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    await tx.emailOtp.deleteMany({ where: { email } });
    const record = await tx.emailOtp.create({
      data: {
        email,
        codeHash: hashOtp(email, code),
        createdAt: now,
        expiresAt: new Date(now.getTime() + OTP_TTL_MS),
      },
      select: { id: true },
    });
    return { id: record.id, code };
  });
}

export async function createAndSendOtp(emailRaw: string) {
  const email = normalizeEmail(emailRaw);
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { error: "البريد الإلكتروني غير صالح" as const };
  }

  const resend = getResendClient();
  if (!resend || !process.env.AUTH_SECRET) {
    return { error: "خدمة تسجيل الدخول غير متاحة حالياً" as const };
  }

  const challenge = await issueOtpChallenge(email);
  if (!challenge) {
    return { error: "انتظر دقيقة بين طلبات إرسال الرمز" as const };
  }

  try {
    const { error } = await resend.emails.send({
      from: getMailFrom(),
      to: email,
      subject: "رمز الدخول — إجاراتي",
      html: `
        <div dir="rtl" style="font-family: Tahoma, Arial, sans-serif; line-height: 1.7;">
          <h2>رمز الدخول إلى إجاراتي</h2>
          <p>رمز التحقق الخاص بك:</p>
          <p style="font-size: 28px; font-weight: 700; letter-spacing: 6px; direction: ltr;">${challenge.code}</p>
          <p>صالح لمدة 10 دقائق.</p>
        </div>
      `,
    });
    if (!error) return { ok: true as const, email };
  } catch {
    // Transport failures take the same path as provider rejections.
  }

  await prisma.emailOtp.updateMany({
    where: { id: challenge.id },
    data: { expiresAt: new Date() },
  });
  return { error: "تعذر إرسال الإيميل. حاول مرة أخرى بعد دقيقة." as const };
}

export async function verifyOtpCode(emailRaw: string, codeRaw: string) {
  const email = normalizeEmail(emailRaw);
  const code = codeRaw.trim();

  if (!/^\d{6}$/.test(code)) {
    return { error: "الرمز يجب أن يكون 6 أرقام" as const };
  }
  if (email.length > 254 || !process.env.AUTH_SECRET) {
    return { error: "تعذر التحقق من الرمز" as const };
  }

  return prisma.$transaction(async (tx) => {
    await lockEmail(tx, email);
    const now = new Date();
    const record = await tx.emailOtp.findFirst({
      where: { email },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    if (!record) return { error: "اطلب رمزاً جديداً أولاً" as const };
    if (record.expiresAt <= now) {
      return { error: "الرمز غير متاح. اطلب رمزاً جديداً" as const };
    }
    if (record.attempts >= MAX_ATTEMPTS) {
      return { error: "محاولات كثيرة. اطلب رمزاً جديداً" as const };
    }

    const hash = Buffer.from(hashOtp(email, code), "hex");
    const expected = Buffer.from(record.codeHash, "hex");
    if (expected.length !== hash.length || !timingSafeEqual(hash, expected)) {
      await tx.emailOtp.update({
        where: { id: record.id },
        data: { attempts: { increment: 1 } },
      });
      return { error: "الرمز غير صحيح" as const };
    }

    await tx.emailOtp.update({
      where: { id: record.id },
      data: { expiresAt: now },
    });
    const user = await tx.user.upsert({
      where: { email },
      create: { email },
      update: {},
    });
    return { ok: true as const, user };
  });
}
