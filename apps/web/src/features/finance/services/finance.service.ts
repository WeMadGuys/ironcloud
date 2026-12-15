import {
  dateRangeKey,
  resolveOrderDateRange,
  type DateRange,
  type OrderDatePreset,
} from '@/features/orders/utils/datePresets';
import { castRows } from '@/lib/query';
import { getSupabase } from '@/lib/supabase';
import { endOfDay, startOfDay, toISODate } from '@/utils/format';

const TXN_PAGE = 1000;
const ORDER_PAGE = 1000;
const ADDRESS_PAGE = 1000;
const CUSTOMER_ID_CHUNK = 150;

const EXCLUDED_BILL_STATUSES = new Set(['draft', 'cancelled']);

type OrderEmbed = {
  id: string;
  order_number: string;
  status: string;
  total_amount: number;
  payment_status: string;
  created_at: string;
  community_id: string;
  profiles: { full_name: string } | { full_name: string }[] | null;
  communities: { name: string } | { name: string }[] | null;
};

type WalletDebitRow = {
  id: string;
  amount: number;
  order_id: string;
  created_at: string;
  orders: OrderEmbed | OrderEmbed[] | null;
};

type PaidCollectionRow = {
  id: string;
  order_id: string;
  wallet_amount: number;
  qr_amount: number;
  paid_at: string | null;
  orders: OrderEmbed | OrderEmbed[] | null;
};

type RefundRow = {
  id: string;
  order_id: string;
  amount: number;
  kind: string;
  description: string;
  created_at: string;
  orders: { order_number: string } | { order_number: string }[] | null;
};

type BilledOrderRow = {
  id: string;
  order_number: string;
  status: string;
  payment_status: string;
  total_amount: number;
  created_at: string;
};

const WALLET_DEBIT_SELECT = `
  id, amount, order_id, created_at,
  orders!inner(
    id, order_number, status, total_amount, payment_status, created_at, community_id,
    profiles!orders_customer_id_fkey(full_name),
    communities(name)
  )
`;

const PAID_COLLECTION_SELECT = `
  id, order_id, wallet_amount, qr_amount, paid_at,
  orders!inner(
    id, order_number, status, total_amount, payment_status, created_at, community_id,
    profiles!orders_customer_id_fkey(full_name),
    communities(name)
  )
`;

const REFUND_SELECT = `
  id, order_id, amount, kind, description, created_at,
  orders!inner(order_number, community_id)
`;

function firstEmbed<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

function debitAmount(row: WalletDebitRow): number {
  return Math.abs(Number(row.amount ?? 0));
}

async function customerIdsInCommunity(communityId: string): Promise<string[]> {
  const supabase = getSupabase();
  const ids = new Set<string>();

  for (let from = 0; ; from += ADDRESS_PAGE) {
    const { data, error } = await supabase
      .from('addresses')
      .select('customer_id')
      .eq('community_id', communityId)
      .order('id', { ascending: true })
      .range(from, from + ADDRESS_PAGE - 1);

    if (error) {
      console.error('[finance] community customers', error.message);
      return [];
    }

    const page = castRows<{ customer_id: string }>(data);
    for (const row of page) {
      if (row.customer_id) ids.add(row.customer_id);
    }
    if (page.length < ADDRESS_PAGE) break;
  }

  return [...ids];
}

async function sumWalletBalance(communityId?: string): Promise<number> {
  const supabase = getSupabase();

  if (!communityId) {
    let total = 0;
    for (let from = 0; ; from += TXN_PAGE) {
      const { data, error } = await supabase
        .from('wallets')
        .select('balance')
        .order('id', { ascending: true })
        .range(from, from + TXN_PAGE - 1);

      if (error) {
        console.error('[finance] wallets', error.message);
        return total;
      }

      const page = castRows<{ balance: number }>(data);
      total += page.reduce((s, w) => s + Number(w.balance ?? 0), 0);
      if (page.length < TXN_PAGE) break;
    }
    return total;
  }

  const customerIds = await customerIdsInCommunity(communityId);
  if (customerIds.length === 0) return 0;

  let total = 0;
  for (let i = 0; i < customerIds.length; i += CUSTOMER_ID_CHUNK) {
    const chunk = customerIds.slice(i, i + CUSTOMER_ID_CHUNK);
    const { data, error } = await supabase
      .from('wallets')
      .select('balance')
      .in('customer_id', chunk);

    if (error) {
      console.error('[finance] wallets', error.message);
      continue;
    }

    total += castRows<{ balance: number }>(data).reduce(
      (s, w) => s + Number(w.balance ?? 0),
      0,
    );
  }

  return total;
}

async function fetchWalletDebits(
  range: DateRange,
  communityId?: string,
): Promise<WalletDebitRow[]> {
  const supabase = getSupabase();
  const rangeStart = range.from;
  const rangeEnd = range.to;
  if (!rangeStart || !rangeEnd) return [];

  const rows: WalletDebitRow[] = [];
  for (let from = 0; ; from += TXN_PAGE) {
    let query = supabase
      .from('wallet_transactions')
      .select(WALLET_DEBIT_SELECT)
      .eq('type', 'debit')
      .not('order_id', 'is', null)
      .gte('created_at', rangeStart.toISOString())
      .lte('created_at', rangeEnd.toISOString())
      .order('id', { ascending: true })
      .range(from, from + TXN_PAGE - 1);

    if (communityId) query = query.eq('orders.community_id', communityId);

    const { data, error } = await query;
    if (error) {
      console.error('[finance] wallet debits', error.message);
      return rows;
    }

    const page = castRows<WalletDebitRow>(data);
    rows.push(...page);
    if (page.length < TXN_PAGE) break;
  }

  return rows;
}

async function fetchPaidCollections(
  range: DateRange,
  communityId?: string,
): Promise<PaidCollectionRow[]> {
  const supabase = getSupabase();
  const rangeStart = range.from;
  const rangeEnd = range.to;
  if (!rangeStart || !rangeEnd) return [];

  const rows: PaidCollectionRow[] = [];
  for (let from = 0; ; from += TXN_PAGE) {
    let query = supabase
      .from('delivery_collections')
      .select(PAID_COLLECTION_SELECT)
      .eq('status', 'paid')
      .not('paid_at', 'is', null)
      .gte('paid_at', rangeStart.toISOString())
      .lte('paid_at', rangeEnd.toISOString())
      .order('id', { ascending: true })
      .range(from, from + TXN_PAGE - 1);

    if (communityId) query = query.eq('orders.community_id', communityId);

    const { data, error } = await query;
    if (error) {
      console.error('[finance] delivery collections', error.message);
      return rows;
    }

    const page = castRows<PaidCollectionRow>(data);
    rows.push(...page);
    if (page.length < TXN_PAGE) break;
  }

  return rows;
}

async function fetchRefundsInRange(
  range: DateRange,
  communityId?: string,
): Promise<RefundRow[]> {
  const supabase = getSupabase();
  const rangeStart = range.from;
  const rangeEnd = range.to;
  if (!rangeStart || !rangeEnd) return [];

  const rows: RefundRow[] = [];
  for (let from = 0; ; from += TXN_PAGE) {
    let query = supabase
      .from('order_refunds')
      .select(REFUND_SELECT)
      .gte('created_at', rangeStart.toISOString())
      .lte('created_at', rangeEnd.toISOString())
      .order('id', { ascending: true })
      .range(from, from + TXN_PAGE - 1);

    if (communityId) query = query.eq('orders.community_id', communityId);

    const { data, error } = await query;
    if (error) {
      console.error('[finance] refunds', error.message);
      return rows;
    }

    const page = castRows<RefundRow>(data);
    rows.push(...page);
    if (page.length < TXN_PAGE) break;
  }

  return rows;
}

async function fetchBilledOrdersInRange(
  range: DateRange,
  communityId?: string,
): Promise<BilledOrderRow[]> {
  const supabase = getSupabase();
  const rangeStart = range.from;
  const rangeEnd = range.to;
  if (!rangeStart || !rangeEnd) return [];

  const rows: BilledOrderRow[] = [];
  for (let from = 0; ; from += ORDER_PAGE) {
    let query = supabase
      .from('orders')
      .select('id, order_number, status, payment_status, total_amount, created_at')
      .gte('created_at', rangeStart.toISOString())
      .lte('created_at', rangeEnd.toISOString())
      .order('id', { ascending: true })
      .range(from, from + ORDER_PAGE - 1);

    if (communityId) query = query.eq('community_id', communityId);

    const { data, error } = await query;
    if (error) {
      console.error('[finance] billed orders', error.message);
      return rows;
    }

    const raw = castRows<BilledOrderRow>(data);
    rows.push(...raw.filter((o) => !EXCLUDED_BILL_STATUSES.has(o.status)));
    if (raw.length < ORDER_PAGE) break;
  }

  return rows;
}

export type OutstandingOrderRow = {
  id: string;
  order_number: string;
  status: string;
  payment_status: string;
  total_amount: number;
};

async function fetchOutstandingOrders(communityId?: string): Promise<OutstandingOrderRow[]> {
  const supabase = getSupabase();
  const rows: OutstandingOrderRow[] = [];

  for (let from = 0; ; from += ORDER_PAGE) {
    let query = supabase
      .from('orders')
      .select('id, order_number, status, payment_status, total_amount')
      .in('payment_status', ['unpaid', 'insufficient_funds'])
      .gt('total_amount', 0)
      .order('total_amount', { ascending: false })
      .range(from, from + ORDER_PAGE - 1);

    if (communityId) query = query.eq('community_id', communityId);

    const { data, error } = await query;
    if (error) {
      console.error('[finance] outstanding', error.message);
      return rows;
    }

    const page = castRows<OutstandingOrderRow>(data).filter(
      (o) => !EXCLUDED_BILL_STATUSES.has(o.status),
    );
    rows.push(...page);
    if ((data ?? []).length < ORDER_PAGE) break;
  }

  return rows;
}

export type FinanceCollectionRow = {
  orderId: string;
  orderNumber: string;
  customerName: string;
  communityName: string;
  walletAmount: number;
  qrAmount: number;
  total: number;
  paidAt: string | null;
};

export type FinanceRefundRow = {
  id: string;
  orderNumber: string;
  amount: number;
  kind: string;
  description: string;
  createdAt: string;
};

export type FinanceBundle = {
  kpis: {
    paymentCollected: number;
    walletCollected: number;
    qrCollected: number;
    netCollected: number;
    refunds: number;
    billed: number;
    outstanding: number;
    outstandingUnpaid: number;
    outstandingInsufficient: number;
    walletFloat: number;
  };
  dailyCollected: { date: string; wallet: number; qr: number }[];
  paymentMix: { name: string; value: number }[];
  collections: FinanceCollectionRow[];
  openBills: OutstandingOrderRow[];
  refunds: FinanceRefundRow[];
};

function enumerateDays(range: DateRange): string[] {
  if (!range.from || !range.to) return [];
  const days: string[] = [];
  const cursor = startOfDay(range.from);
  const end = startOfDay(range.to);
  while (cursor.getTime() <= end.getTime()) {
    days.push(toISODate(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return days;
}

function buildCollectionRows(
  debits: WalletDebitRow[],
  collections: PaidCollectionRow[],
): FinanceCollectionRow[] {
  const byOrder = new Map<string, FinanceCollectionRow>();

  for (const row of debits) {
    const order = firstEmbed(row.orders);
    if (!order) continue;
    const amount = debitAmount(row);
    const existing = byOrder.get(order.id);
    const paidAt = row.created_at;
    if (existing) {
      existing.walletAmount += amount;
      existing.total += amount;
      if (paidAt && (!existing.paidAt || paidAt > existing.paidAt)) {
        existing.paidAt = paidAt;
      }
      continue;
    }
    byOrder.set(order.id, {
      orderId: order.id,
      orderNumber: order.order_number,
      customerName: firstEmbed(order.profiles)?.full_name ?? '—',
      communityName: firstEmbed(order.communities)?.name ?? '—',
      walletAmount: amount,
      qrAmount: 0,
      total: amount,
      paidAt,
    });
  }

  for (const row of collections) {
    const order = firstEmbed(row.orders);
    if (!order) continue;
    const qr = Number(row.qr_amount ?? 0);
    if (qr <= 0) continue;
    const paidAt = row.paid_at;
    const existing = byOrder.get(order.id);
    if (existing) {
      existing.qrAmount += qr;
      existing.total += qr;
      if (paidAt && (!existing.paidAt || paidAt > existing.paidAt)) {
        existing.paidAt = paidAt;
      }
      continue;
    }
    byOrder.set(order.id, {
      orderId: order.id,
      orderNumber: order.order_number,
      customerName: firstEmbed(order.profiles)?.full_name ?? '—',
      communityName: firstEmbed(order.communities)?.name ?? '—',
      walletAmount: 0,
      qrAmount: qr,
      total: qr,
      paidAt,
    });
  }

  return [...byOrder.values()].sort((a, b) => b.total - a.total);
}

function buildDailyCollected(
  range: DateRange,
  debits: WalletDebitRow[],
  collections: PaidCollectionRow[],
): { date: string; wallet: number; qr: number }[] {
  const dayMap = new Map<string, { wallet: number; qr: number }>();
  for (const day of enumerateDays(range)) {
    dayMap.set(day, { wallet: 0, qr: 0 });
  }

  for (const row of debits) {
    const day = toISODate(new Date(row.created_at));
    const bucket = dayMap.get(day);
    if (bucket) bucket.wallet += debitAmount(row);
  }

  for (const row of collections) {
    if (!row.paid_at) continue;
    const day = toISODate(new Date(row.paid_at));
    const bucket = dayMap.get(day);
    if (bucket) bucket.qr += Number(row.qr_amount ?? 0);
  }

  return enumerateDays(range).map((date) => {
    const bucket = dayMap.get(date) ?? { wallet: 0, qr: 0 };
    return { date, wallet: bucket.wallet, qr: bucket.qr };
  });
}

function buildPaymentMix(billed: BilledOrderRow[]): { name: string; value: number }[] {
  const sums = { paid: 0, unpaid: 0, insufficient_funds: 0 };
  for (const order of billed) {
    const amount = Number(order.total_amount ?? 0);
    if (amount <= 0) continue;
    if (order.payment_status === 'paid') sums.paid += amount;
    else if (order.payment_status === 'insufficient_funds') sums.insufficient_funds += amount;
    else sums.unpaid += amount;
  }

  return [
    { name: 'Paid', value: sums.paid },
    { name: 'Unpaid', value: sums.unpaid },
    { name: 'Insufficient funds', value: sums.insufficient_funds },
  ].filter((d) => d.value > 0);
}

export const fetchFinanceBundle = async (
  range: DateRange,
  communityId?: string,
): Promise<FinanceBundle> => {
  const effectiveRange: DateRange =
    range.from || range.to ? range : resolveOrderDateRange('this_month');

  const [debits, paidCollections, refundRows, billedOrders, outstanding, walletFloat] =
    await Promise.all([
    fetchWalletDebits(effectiveRange, communityId),
    fetchPaidCollections(effectiveRange, communityId),
    fetchRefundsInRange(effectiveRange, communityId),
    fetchBilledOrdersInRange(effectiveRange, communityId),
    fetchOutstandingOrders(communityId),
    sumWalletBalance(communityId),
    ]);

  const walletCollected = debits.reduce((s, row) => s + debitAmount(row), 0);
  const qrCollected = paidCollections.reduce(
    (s, row) => s + Number(row.qr_amount ?? 0),
    0,
  );
  const paymentCollected = walletCollected + qrCollected;
  const refunds = refundRows.reduce((s, row) => s + Number(row.amount ?? 0), 0);
  const billedTotal = billedRowsReduce(billedOrders);
  const outstandingUnpaid = outstanding
    .filter((o) => o.payment_status === 'unpaid')
    .reduce((s, o) => s + Number(o.total_amount ?? 0), 0);
  const outstandingInsufficient = outstanding
    .filter((o) => o.payment_status === 'insufficient_funds')
    .reduce((s, o) => s + Number(o.total_amount ?? 0), 0);

  const collections = buildCollectionRows(debits, paidCollections);
  const refundsList: FinanceRefundRow[] = refundRows
    .map((row) => ({
      id: row.id,
      orderNumber: firstEmbed(row.orders)?.order_number ?? '—',
      amount: Number(row.amount ?? 0),
      kind: row.kind,
      description: row.description,
      createdAt: row.created_at,
    }))
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  return {
    kpis: {
      paymentCollected,
      walletCollected,
      qrCollected,
      netCollected: paymentCollected - refunds,
      refunds,
      billed: billedTotal,
      outstanding: outstandingUnpaid + outstandingInsufficient,
      outstandingUnpaid,
      outstandingInsufficient,
      walletFloat,
    },
    dailyCollected: buildDailyCollected(effectiveRange, debits, paidCollections),
    paymentMix: buildPaymentMix(billedOrders),
    collections,
    openBills: outstanding.slice(0, 100),
    refunds: refundsList,
  };
};

function billedRowsReduce(billed: BilledOrderRow[]): number {
  return billed.reduce((s, o) => s + Number(o.total_amount ?? 0), 0);
}

export const financeQueryKey = (
  preset: OrderDatePreset,
  customFrom: string,
  customTo: string,
  communityId: string,
) => ['admin-finance', dateRangeKey(preset, customFrom, customTo), communityId || 'all'];

export const resolveFinanceRange = (
  preset: OrderDatePreset,
  customFrom: string,
  customTo: string,
): DateRange => resolveOrderDateRange(preset, customFrom, customTo);

const FINANCE_ASSETS_BUCKET = 'finance-assets';
const DELIVERY_UPI_QR_KEY = 'delivery_upi_qr';
const MAX_QR_BYTES = 5 * 1024 * 1024;
const ALLOWED_QR_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

function extensionForMime(mime: string): string {
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  return 'jpg';
}

export async function fetchDeliveryUpiQr(): Promise<string | null> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('system_settings')
    .select('value')
    .eq('key', DELIVERY_UPI_QR_KEY)
    .maybeSingle();

  if (error) {
    console.error('[finance] delivery_upi_qr', error.message);
    return null;
  }

  const value = data?.value as { imageUrl?: string } | null;
  const url = typeof value?.imageUrl === 'string' ? value.imageUrl.trim() : '';
  return url || null;
}

export async function saveDeliveryUpiQr(imageUrl: string): Promise<void> {
  const supabase = getSupabase();
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();
  if (userError || !user) {
    throw new Error('Please sign in again to save settings');
  }

  const { error } = await supabase.from('system_settings').upsert({
    key: DELIVERY_UPI_QR_KEY,
    value: { imageUrl },
    updated_by: user.id,
    updated_at: new Date().toISOString(),
  });

  if (error) throw new Error(error.message);
}

/** Upload a delivery UPI QR image and persist its public URL in system_settings. */
export async function uploadDeliveryUpiQr(file: File): Promise<string> {
  if (!ALLOWED_QR_TYPES.has(file.type)) {
    throw new Error('Use a JPEG, PNG, or WebP image');
  }
  if (file.size > MAX_QR_BYTES) {
    throw new Error('Image must be 5 MB or smaller');
  }

  const supabase = getSupabase();
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();
  if (userError || !user) {
    throw new Error('Please sign in again to upload images');
  }

  const ext = extensionForMime(file.type);
  const path = `delivery-upi/${user.id}/${Date.now()}.${ext}`;

  const { error: uploadError } = await supabase.storage
    .from(FINANCE_ASSETS_BUCKET)
    .upload(path, file, {
      contentType: file.type,
      upsert: false,
    });

  if (uploadError) {
    throw new Error(uploadError.message);
  }

  const { data: urlData } = supabase.storage.from(FINANCE_ASSETS_BUCKET).getPublicUrl(path);
  const imageUrl = `${urlData.publicUrl}?v=${Date.now()}`;
  await saveDeliveryUpiQr(imageUrl);
  return imageUrl;
}

export const exportCollectionsCSV = (rows: FinanceCollectionRow[]): string => {
  const header = 'Order Number,Wallet,QR,Total,Paid At\n';
  const body = rows
    .map((r) =>
      [
        r.orderNumber,
        r.walletAmount.toFixed(2),
        r.qrAmount.toFixed(2),
        r.total.toFixed(2),
        r.paidAt ?? '',
      ].join(','),
    )
    .join('\n');
  return header + body;
};