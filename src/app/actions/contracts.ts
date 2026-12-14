"use server";

import type { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { redirect, unstable_rethrow } from "next/navigation";
import { z } from "zod";
import type { ActionState } from "@/app/actions/buildings";
import { syncContractInstallments } from "@/lib/contract-installments";
import { nextContractTerm, parseDateInput, startOfDayLocal, toDateKey } from "@/lib/dates";
import { isEndedContract, isOpenContract } from "@/lib/format";
import { buildInstallmentSchedule, InstallmentScheduleError } from "@/lib/installments";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/session";
import {
  contractNumberSchema,
  firstZodError,
  moneySchema,
  personNameSchema,
  saudiMobileSchema,
  saudiNationalIdSchema,
} from "@/lib/validation";

const contractSchema = z.object({
  flatId: z.string().min(1).optional(),
  tenantName: personNameSchema,
  tenantMobile: saudiMobileSchema,
  tenantNationalId: saudiNationalIdSchema,
  contractNumber: contractNumberSchema,
  startDate: z.string().min(1, "اختر تاريخ بداية العقد"),
  endDate: z.string().min(1, "اختر تاريخ نهاية العقد"),
  rentAmount: moneySchema("مبلغ الإيجار", { min: 1 }),
  installmentCount: z.coerce
    .number()
    .int()
    .refine((v) => [1, 2, 3, 4, 12].includes(v), {
      message: "عدد الدفعات غير صالح",
    }),
});

class ContractActionError extends Error {}

async function lockFlat(tx: Prisma.TransactionClient, flatId: string, ownerId: string) {
  const rows = await tx.$queryRaw<{ buildingId: string }[]>`
    SELECT f."buildingId" FROM "Flat" f
    JOIN "Building" b ON b.id = f."buildingId"
    WHERE f.id = ${flatId} AND b."ownerId" = ${ownerId}
    FOR UPDATE OF f
  `;
  if (!rows[0]) throw new ContractActionError("الشقة غير موجودة");
  return { id: flatId, buildingId: rows[0].buildingId };
}

async function prepareNextContract(tx: Prisma.TransactionClient, flatId: string) {
  const today = startOfDayLocal(new Date());
  const open = await tx.contract.findFirst({
    where: { flatId, status: "active", endDate: { gte: today } },
    select: { id: true },
  });
  if (open) throw new ContractActionError("يوجد عقد ساري على هذه الشقة");
  await tx.contract.updateMany({
    where: { flatId, status: "active" },
    data: { status: "inactive" },
  });
}

function refreshContractViews(flat: { id: string; buildingId: string }) {
  revalidatePath(`/flats/${flat.id}`);
  revalidatePath(`/buildings/${flat.buildingId}`);
  revalidatePath("/dashboard");
}

function parseContractForm(formData: FormData, withFlatId: boolean) {
  return {
    ...(withFlatId ? { flatId: String(formData.get("flatId") || "") } : {}),
    tenantName: formData.get("tenantName"),
    tenantMobile: formData.get("tenantMobile"),
    tenantNationalId: String(formData.get("tenantNationalId") ?? ""),
    contractNumber: formData.get("contractNumber"),
    startDate: formData.get("startDate"),
    endDate: formData.get("endDate"),
    rentAmount: formData.get("rentAmount"),
    installmentCount: formData.get("installmentCount"),
  };
}

function parseContractDates(startRaw: string, endRaw: string) {
  const startDate = parseDateInput(startRaw);
  const endDate = parseDateInput(endRaw);
  if (endDate.getTime() <= startDate.getTime()) {
    throw new Error("END_BEFORE_START");
  }
  return { startDate, endDate };
}

export async function createContractAction(
  _: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  const parsed = contractSchema
    .extend({ flatId: z.string().min(1) })
    .safeParse(parseContractForm(formData, true));

  if (!parsed.success) return { error: firstZodError(parsed.error) };

  let startDate: Date;
  let endDate: Date;
  try {
    ({ startDate, endDate } = parseContractDates(
      parsed.data.startDate,
      parsed.data.endDate,
    ));
  } catch (e) {
    if (e instanceof Error && e.message === "END_BEFORE_START") {
      return { error: "تاريخ النهاية يجب أن يكون بعد البداية" };
    }
    return { error: "التواريخ غير صالحة — اخترها من التقويم" };
  }

  try {
    const schedule = buildInstallmentSchedule(
      startDate,
      endDate,
      parsed.data.rentAmount,
      parsed.data.installmentCount,
    );
    const flat = await prisma.$transaction(async (tx) => {
      const flat = await lockFlat(tx, parsed.data.flatId, user.id);
      await prepareNextContract(tx, flat.id);
      await tx.contract.create({
        data: {
          flat: { connect: { id: flat.id } },
          tenant: {
            create: {
              ownerId: user.id,
              name: parsed.data.tenantName,
              mobile: parsed.data.tenantMobile,
              nationalId: parsed.data.tenantNationalId || null,
            },
          },
          contractNumber: parsed.data.contractNumber,
          startDate,
          endDate,
          rentAmount: parsed.data.rentAmount,
          installmentCount: parsed.data.installmentCount,
          installments: { createMany: { data: schedule } },
        },
      });
      return flat;
    });

    refreshContractViews(flat);
    redirect(`/flats/${flat.id}`);
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ContractActionError || error instanceof InstallmentScheduleError) {
      return { error: error.message };
    }
    return { error: "تعذر حفظ العقد. حاول مرة أخرى" };
  }
}

export async function updateContractAction(
  contractId: string,
  _: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  const existing = await prisma.contract.findFirst({
    where: { id: contractId, flat: { building: { ownerId: user.id } } },
    select: { flatId: true },
  });
  if (!existing) return { error: "العقد غير موجود" };

  const parsed = contractSchema.safeParse(parseContractForm(formData, false));
  if (!parsed.success) return { error: firstZodError(parsed.error) };

  let startDate: Date;
  let endDate: Date;
  try {
    ({ startDate, endDate } = parseContractDates(
      parsed.data.startDate,
      parsed.data.endDate,
    ));
  } catch (e) {
    if (e instanceof Error && e.message === "END_BEFORE_START") {
      return { error: "تاريخ النهاية يجب أن يكون بعد البداية" };
    }
    return { error: "التواريخ غير صالحة — اخترها من التقويم" };
  }

  try {
    const flat = await prisma.$transaction(async (tx) => {
      const flat = await lockFlat(tx, existing.flatId, user.id);
      const contract = await tx.contract.findUnique({ where: { id: contractId } });
      if (!contract || !isOpenContract(contract.startDate, contract.endDate, contract.status)) {
        throw new ContractActionError("لا يمكن تعديل عقد منتهٍ");
      }
      const termChanged =
        toDateKey(startDate) !== toDateKey(contract.startDate) ||
        toDateKey(endDate) !== toDateKey(contract.endDate);
      if (
        termChanged ||
        parsed.data.rentAmount !== contract.rentAmount ||
        parsed.data.installmentCount !== contract.installmentCount
      ) {
        const schedule = buildInstallmentSchedule(startDate, endDate, parsed.data.rentAmount, parsed.data.installmentCount);
        await syncContractInstallments(tx, contractId, schedule, endDate, {
          allowLegacyLatePayments: !termChanged,
        });
      }

      const tenantData = {
        name: parsed.data.tenantName,
        mobile: parsed.data.tenantMobile,
        nationalId: parsed.data.tenantNationalId || null,
      };
      const sharesTenant = await tx.contract.count({
        where: { tenantId: contract.tenantId, id: { not: contractId } },
      });
      if (!sharesTenant) {
        await tx.tenant.update({ where: { id: contract.tenantId }, data: tenantData });
      }

      await tx.contract.update({
        where: { id: contractId },
        data: {
          contractNumber: parsed.data.contractNumber,
          startDate,
          endDate,
          rentAmount: parsed.data.rentAmount,
          installmentCount: parsed.data.installmentCount,
          ...(sharesTenant ? { tenant: { create: { ownerId: user.id, ...tenantData } } } : {}),
        },
      });

      return flat;
    });

    refreshContractViews(flat);
    redirect(`/flats/${existing.flatId}`);
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ContractActionError || error instanceof InstallmentScheduleError) {
      return { error: error.message };
    }
    return { error: "تعذر تعديل العقد. حاول مرة أخرى" };
  }
}

export async function markInstallmentPaidAction(installmentId: string) {
  await setInstallmentPaid(installmentId, true);
}

export async function markInstallmentUnpaidAction(installmentId: string) {
  await setInstallmentPaid(installmentId, false);
}

async function setInstallmentPaid(installmentId: string, paid: boolean) {
  const user = await requireUser();
  const installment = await prisma.installment.findFirst({
    where: {
      id: installmentId,
      contract: { flat: { building: { ownerId: user.id } } },
    },
    select: { contract: { select: { flatId: true } } },
  });
  if (!installment) throw new Error("الدفعة غير موجودة");

  const flat = await prisma.$transaction(async (tx) => {
    const flat = await lockFlat(tx, installment.contract.flatId, user.id);
    const now = new Date();
    await tx.installment.updateMany({
      where: {
        id: installmentId,
        status: paid ? { not: "paid" } : "paid",
        contract: { flatId: flat.id, status: "active", endDate: { gte: startOfDayLocal(now) } },
      },
      data: { status: paid ? "paid" : "pending", paidAt: paid ? now : null },
    });
    return flat;
  });

  refreshContractViews(flat);
}

export async function endContractAction(contractId: string) {
  const user = await requireUser();
  const contract = await prisma.contract.findFirst({
    where: { id: contractId, flat: { building: { ownerId: user.id } } },
    select: { flatId: true },
  });
  if (!contract) throw new Error("العقد غير موجود");

  const flat = await prisma.$transaction(async (tx) => {
    const flat = await lockFlat(tx, contract.flatId, user.id);
    await tx.contract.updateMany({
      where: { id: contractId, status: "active" },
      data: { status: "inactive" },
    });
    return flat;
  });

  refreshContractViews(flat);
}

/**
 * Renew an ended contract with the same tenant, rent, installment count,
 * and duration. For any change, the owner should create a new contract.
 */
export async function renewContractAction(contractId: string) {
  const user = await requireUser();
  const previous = await prisma.contract.findFirst({
    where: { id: contractId, flat: { building: { ownerId: user.id } } },
    select: { flatId: true },
  });
  if (!previous) throw new Error("العقد غير موجود");

  const flat = await prisma.$transaction(async (tx) => {
    const flat = await lockFlat(tx, previous.flatId, user.id);
    const latest = await tx.contract.findFirst({
      where: { flatId: flat.id },
      orderBy: [{ endDate: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      include: { tenant: true },
    });
    if (!latest || latest.id !== contractId || !isEndedContract(latest.endDate, latest.status)) {
      throw new ContractActionError("لا يمكن التجديد قبل انتهاء العقد الحالي");
    }
    const term = nextContractTerm(latest.startDate, latest.endDate);
    const schedule = buildInstallmentSchedule(term.startDate, term.endDate, latest.rentAmount, latest.installmentCount);
    await prepareNextContract(tx, flat.id);
    await tx.contract.create({
      data: {
        flat: { connect: { id: flat.id } },
        tenant: {
          create: {
            ownerId: user.id,
            name: latest.tenant.name,
            mobile: latest.tenant.mobile,
            nationalId: latest.tenant.nationalId,
          },
        },
        contractNumber: latest.contractNumber,
        ...term,
        rentAmount: latest.rentAmount,
        installmentCount: latest.installmentCount,
        installments: { createMany: { data: schedule } },
      },
    });
    return flat;
  });

  refreshContractViews(flat);
  redirect(`/flats/${flat.id}`);
}
