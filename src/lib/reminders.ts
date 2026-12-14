import { parseDateInput } from "@/lib/dates";
import {
  formatMoney,
  formatRemainingLabel,
} from "@/lib/format";
import { getMailFrom, getResendClient } from "@/lib/mail";
import { prisma } from "@/lib/prisma";

const RIYADH_TZ = "Asia/Riyadh";
const DAY_MS = 24 * 60 * 60 * 1000;

export type UpcomingRentReminder = {
  installmentId: string;
  amount: number;
  dueDate: Date;
  daysUntilDue: number;
  buildingName: string;
  flatNumber: string;
  tenantName: string;
  tenantMobile: string;
  contractRemaining: string;
  contractEndDate: Date;
  ownerId: string;
  ownerEmail: string;
};

/** Calendar date key (yyyy-MM-dd) in Saudi Arabia. */
export function riyadhDateKey(date: Date) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: RIYADH_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export function riyadhReminderWindow(now: Date, daysAhead: number) {
  const todayStart = Date.parse(`${riyadhDateKey(now)}T00:00:00+03:00`);
  const start = new Date(todayStart + daysAhead * DAY_MS);
  return { start, end: new Date(start.getTime() + DAY_MS), key: riyadhDateKey(start) };
}

/**
 * Unpaid installments for active contracts whose due date is exactly
 * `daysAhead` calendar days from today (Riyadh). Default: 10.
 */
export async function getRentRemindersDueInDays(
  daysAhead = 10,
  now = new Date(),
): Promise<UpcomingRentReminder[]> {
  const target = riyadhReminderWindow(now, daysAhead);
  const today = parseDateInput(riyadhDateKey(now));

  const installments = await prisma.installment.findMany({
    where: {
      status: { not: "paid" },
      dueDate: {
        gte: target.start,
        lt: target.end,
      },
      contract: {
        status: "active",
        endDate: { gte: target.start },
      },
    },
    orderBy: [{ dueDate: "asc" }, { id: "asc" }],
    include: {
      contract: {
        include: {
          tenant: true,
          flat: {
            include: {
              building: {
                include: {
                  owner: true,
                },
              },
            },
          },
        },
      },
    },
  });

  return installments.map((inst) => ({
    installmentId: inst.id,
    amount: inst.amount,
    dueDate: inst.dueDate,
    daysUntilDue: daysAhead,
    buildingName: inst.contract.flat.building.name,
    flatNumber: inst.contract.flat.flatNumber,
    tenantName: inst.contract.tenant.name,
    tenantMobile: inst.contract.tenant.mobile,
    contractRemaining: formatRemainingLabel(
      parseDateInput(riyadhDateKey(inst.contract.endDate)),
      today,
    ),
    contractEndDate: inst.contract.endDate,
    ownerId: inst.contract.flat.building.ownerId,
    ownerEmail: inst.contract.flat.building.owner.email,
  }));
}

function escapeHtml(text: string) {
  const entities: Record<string, string> = {
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  };
  return text.replace(/[&<>"']/g, (character) => entities[character]!);
}

export function buildReminderEmailHtml(
  ownerEmail: string,
  items: UpcomingRentReminder[],
  withinDays: number,
) {
  const rows = items
    .map((item) => {
      const when =
        item.daysUntilDue === 0
          ? "اليوم"
          : item.daysUntilDue === 1
            ? "غداً"
            : `بعد ${item.daysUntilDue} أيام`;
      return `
        <tr>
          <td style="padding:10px;border-bottom:1px solid #d5ddd8;">${escapeHtml(item.buildingName)}</td>
          <td style="padding:10px;border-bottom:1px solid #d5ddd8;">شقة ${escapeHtml(item.flatNumber)}</td>
          <td style="padding:10px;border-bottom:1px solid #d5ddd8;">${escapeHtml(item.tenantName)}<br/><span style="color:#6a7a72;direction:ltr;display:inline-block;">${escapeHtml(item.tenantMobile)}</span></td>
          <td style="padding:10px;border-bottom:1px solid #d5ddd8;">${riyadhDateKey(item.dueDate)}<br/><strong>${when}</strong></td>
          <td style="padding:10px;border-bottom:1px solid #d5ddd8;"><strong>${formatMoney(item.amount)} ر.س</strong></td>
          <td style="padding:10px;border-bottom:1px solid #d5ddd8;">${escapeHtml(item.contractRemaining)}</td>
        </tr>
      `;
    })
    .join("");

  const total = items.reduce((sum, i) => sum + i.amount, 0);

  return `
    <div dir="rtl" style="font-family: Tahoma, Arial, sans-serif; line-height: 1.7; color: #14201c;">
      <h2 style="color:#1f6b5c;margin:0 0 8px;">تذكير إيجارات قادمة — إجاراتي</h2>
      <p style="color:#5c6b64;margin:0 0 16px;">
        إلى ${escapeHtml(ownerEmail)}<br/>
        لديك <strong>${items.length}</strong> دفعة إيجار بعد ${withinDays} أيام
        بإجمالي <strong>${formatMoney(total)} ر.س</strong>.
      </p>
      <table style="width:100%;border-collapse:collapse;font-size:14px;">
        <thead>
          <tr style="background:#f4f7f5;text-align:right;">
            <th style="padding:10px;">العمارة</th>
            <th style="padding:10px;">الشقة</th>
            <th style="padding:10px;">المستأجر</th>
            <th style="padding:10px;">الاستحقاق</th>
            <th style="padding:10px;">المبلغ</th>
            <th style="padding:10px;">متبقي العقد</th>
          </tr>
        </thead>
        <tbody>
          ${rows}
        </tbody>
      </table>
      <p style="color:#6a7a72;font-size:13px;margin-top:18px;">
        تذكير تلقائي من تطبيق إجاراتي — يُرسل قبل الاستحقاق بـ ${withinDays} أيام.
      </p>
    </div>
  `;
}

export type AutoReminderResult = {
  scanned: number;
  emailsSent: number;
  skippedNoMail: boolean;
  failed: number;
};

type SendReminder = (
  message: { from: string; to: string; subject: string; html: string },
  options: { idempotencyKey: string },
) => Promise<{ error: unknown }>;

export async function deliverRentReminders(
  items: UpcomingRentReminder[],
  targetKey: string,
  daysAhead: number,
  send: SendReminder,
): Promise<AutoReminderResult> {
  const byOwner = new Map<string, UpcomingRentReminder[]>();
  for (const item of items) {
    const list = byOwner.get(item.ownerId) ?? [];
    list.push(item);
    byOwner.set(item.ownerId, list);
  }

  let failed = 0;
  let emailsSent = 0;

  for (const [ownerId, ownerItems] of byOwner) {
    const email = ownerItems[0]?.ownerEmail;
    if (!email) continue;

    try {
      const { error } = await send({
        from: getMailFrom(),
        to: email,
        subject: `تذكير: ${ownerItems.length} إيجار بعد ${daysAhead} أيام — إجاراتي`,
        html: buildReminderEmailHtml(email, ownerItems, daysAhead),
      }, { idempotencyKey: `rent-reminders/${targetKey}/${ownerId}` });
      if (error) failed += 1;
      else emailsSent += 1;
    } catch {
      failed += 1;
    }
  }

  return {
    scanned: items.length,
    emailsSent,
    skippedNoMail: false,
    failed,
  };
}

export async function runAutomaticRentReminders(daysAhead = 10): Promise<AutoReminderResult> {
  const resend = getResendClient();
  if (!resend) {
    return { scanned: 0, emailsSent: 0, skippedNoMail: true, failed: 0 };
  }
  const now = new Date();
  const items = await getRentRemindersDueInDays(daysAhead, now);
  const { key } = riyadhReminderWindow(now, daysAhead);
  return deliverRentReminders(items, key, daysAhead, (message, options) =>
    resend.emails.send(message, options),
  );
}
