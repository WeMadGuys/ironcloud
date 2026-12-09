import { NextResponse } from 'next/server';
import crypto from 'node:crypto';

import { requireAdminRequest } from '@/lib/admin-request-auth';
import {
  creditAdminCashback,
  creditWalletTopUp,
  isRazorpayPaymentCredited,
} from '@/lib/wallet-topup';

const MAX_AMOUNT = 100000;
const REASONS = ['recharge', 'gift', 'coupon', 'others'] as const;

type Reason = (typeof REASONS)[number];

type AddBody = {
  customerId?: string;
  amount?: number;
  reason?: string;
  razorpayPaymentId?: string | null;
  couponCode?: string | null;
  note?: string | null;
};

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status });
}

function isReason(value: string): value is Reason {
  return (REASONS as readonly string[]).includes(value);
}

function cashbackDescription(reason: Exclude<Reason, 'recharge'>, note: string): string {
  if (reason === 'others') return `Others: ${note}`;
  const label = reason === 'gift' ? 'Gift' : 'Coupon';
  return note ? `${label}: ${note}` : label;
}

export async function POST(req: Request) {
  const auth = await requireAdminRequest(req);
  if (!auth.ok) return json({ error: auth.error }, auth.status);

  let body: AddBody;
  try {
    body = (await req.json()) as AddBody;
  } catch {
    return json({ error: 'Invalid JSON body.' }, 400);
  }

  const customerId = body.customerId?.trim() ?? '';
  if (!/^[0-9a-f-]{36}$/i.test(customerId)) {
    return json({ error: 'Select a customer.' }, 400);
  }

  const reason = (body.reason ?? '').trim();
  if (!isReason(reason)) {
    return json({ error: 'Select a reason.' }, 400);
  }

  const amount = Math.round(Number(body.amount) * 100) / 100;
  if (!Number.isFinite(amount) || amount <= 0) {
    return json({ error: 'Enter an amount greater than 0.' }, 400);
  }
  if (amount > MAX_AMOUNT) {
    return json({ error: 'Amount exceeds the maximum allowed.' }, 400);
  }

  const note = (body.note ?? '').trim().replace(/\s+/g, ' ');
  if (note.length > 200) {
    return json({ error: 'Note is too long.' }, 400);
  }
  if (reason === 'others' && !note) {
    return json({ error: 'Enter a note for Others.' }, 400);
  }

  try {
    if (reason === 'recharge') {
      const suppliedId = (body.razorpayPaymentId ?? '').trim();
      if (suppliedId.length > 80) {
        return json({ error: 'Razorpay payment ID is too long.' }, 400);
      }
      const razorpayPaymentId = suppliedId || `admin_recharge_${crypto.randomUUID()}`;
      if (suppliedId && (await isRazorpayPaymentCredited(auth.admin, razorpayPaymentId))) {
        return json({ error: 'This Razorpay payment is already credited to a wallet.' }, 409);
      }

      const couponCode = body.couponCode?.trim().toUpperCase() || null;
      const result = await creditWalletTopUp({
        admin: auth.admin,
        customerId,
        amount,
        couponCode,
        razorpayPaymentId,
      });

      if (!result.rechargeTxnId) {
        return json({ error: 'This Razorpay payment is already credited to a wallet.' }, 409);
      }

      await auth.admin.from('audit_logs').insert({
        actor_id: auth.userId,
        action: 'wallet.admin_add',
        entity_type: 'wallet',
        entity_id: customerId,
        after: {
          reason,
          amount,
          bonus: result.bonus,
          balance: result.balance,
          razorpayPaymentId,
          couponCode: result.couponCode,
        },
      });

      return json({
        success: true,
        balance: result.balance,
        amount: result.amount,
        bonus: result.bonus,
        creditTotal: result.creditTotal,
        description: result.couponCode
          ? `Wallet top-up (coupon ${result.couponCode})`
          : 'Wallet top-up',
      });
    }

    const description = cashbackDescription(reason, note);
    const result = await creditAdminCashback({
      admin: auth.admin,
      customerId,
      amount,
      description,
    });

    await auth.admin.from('audit_logs').insert({
      actor_id: auth.userId,
      action: 'wallet.admin_add',
      entity_type: 'wallet',
      entity_id: customerId,
      after: {
        reason,
        amount,
        balance: result.balance,
        description,
      },
    });

    return json({
      success: true,
      balance: result.balance,
      amount,
      bonus: 0,
      creditTotal: amount,
      description,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not add wallet amount.';
    return json({ error: message }, 400);
  }
}
