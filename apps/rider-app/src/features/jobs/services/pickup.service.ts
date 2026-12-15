import { AUTH_PROVIDER, MOCK_RIDER_ID } from '../../../config/auth';
import { getApiBaseUrl } from '../../../lib/api';
import { supabase } from '../../../lib/supabase';
import {
  normalizeGarmentCategory,
  normalizeServiceLine,
  parseGarmentExtraDetails,
  pickBestUnitPrices,
  pieceUnitPrice,
  assertServiceQuantities,
  type GarmentExtraDetails,
  type PricingRuleCandidate,
  type PricingScope,
} from '@ironcloud/db';
import { countActiveOrderBoxes } from './box.service';
import { clearJobsCache } from './jobs.service';
import { getRiderId } from './job-utils';

export type GarmentCatalogItem = {
  serviceId: string;
  name: string;
  unit: string;
  unitPrice: number;
  estimatedDays: number | null;
  extraDetailsEnabled: boolean;
  garmentCategory: string;
  serviceLine: string;
};

export type PickupLineItem = {
  serviceId: string;
  quantity: number;
  extraDetails?: GarmentExtraDetails | null;
};

type EstimatedGarment = {
  service_id?: string;
  serviceId?: string;
  name?: string;
  quantity?: number;
  unit_price?: number;
  unitPrice?: number;
};

function buildPickupDiffNote(params: {
  estimatedAmount: number | null;
  finalAmount: number;
  estimatedGarments: EstimatedGarment[] | null;
  finalLines: { serviceId: string; name: string; quantity: number }[];
}): {
  note: string;
  metadata: Record<string, unknown>;
} {
  const {
    estimatedAmount,
    finalAmount,
    estimatedGarments,
    finalLines,
  } = params;

  const garmentCount = finalLines.reduce((s, l) => s + l.quantity, 0);
  const hasEstimate =
    estimatedAmount != null && Number.isFinite(estimatedAmount);

  if (!hasEstimate) {
    return {
      note: `Pickup Confirmed\n\nFinal Amount\n₹${finalAmount}`,
      metadata: {
        garment_count: garmentCount,
        final_amount: finalAmount,
      },
    };
  }

  const est = Number(estimatedAmount);
  const difference = finalAmount - est;

  if (difference === 0) {
    return {
      note: `Pickup Confirmed\n\nFinal Amount\n₹${finalAmount}`,
      metadata: {
        garment_count: garmentCount,
        estimated_amount: est,
        final_amount: finalAmount,
        difference: 0,
      },
    };
  }

  const estMap = new Map<string, { name: string; quantity: number }>();
  for (const row of estimatedGarments || []) {
    const id = row.service_id || row.serviceId;
    if (!id) continue;
    estMap.set(id, {
      name: row.name || 'Garment',
      quantity: Number(row.quantity || 0),
    });
  }

  const finalMap = new Map(
    finalLines.map((l) => [l.serviceId, { name: l.name, quantity: l.quantity }]),
  );

  const ids = new Set([...estMap.keys(), ...finalMap.keys()]);
  const reasonLines: string[] = [];

  for (const id of ids) {
    const estQty = estMap.get(id)?.quantity ?? 0;
    const finalQty = finalMap.get(id)?.quantity ?? 0;
    const name = finalMap.get(id)?.name || estMap.get(id)?.name || 'Garment';
    const delta = finalQty - estQty;
    if (delta > 0) {
      reasonLines.push(`${delta} Extra ${name} Added`);
    } else if (delta < 0) {
      reasonLines.push(`${Math.abs(delta)} ${name} Removed`);
    }
  }

  const diffLabel = difference > 0 ? `+₹${difference}` : `-₹${Math.abs(difference)}`;
  const reasonBlock =
    reasonLines.length > 0
      ? `\n\nReason:\n${reasonLines.map((line, i) => `${i + 1}. ${line}`).join('\n')}`
      : '';

  return {
    note:
      `Pickup Confirmed\n\nEstimated Amount : ₹${est}\n\nFinal Amount : ₹${finalAmount}\n\nDifference : ${diffLabel}${reasonBlock}`,
    metadata: {
      garment_count: garmentCount,
      estimated_amount: est,
      final_amount: finalAmount,
      difference,
      reason_lines: reasonLines,
    },
  };
}

export class InsufficientWalletError extends Error {
  readonly balance: number;
  readonly amount: number;

  constructor(amount: number, balance: number) {
    super(
      'Ask the customer to add money to their wallet so the amount can be updated.',
    );
    this.name = 'InsufficientWalletError';
    this.amount = amount;
    this.balance = balance;
    Object.setPrototypeOf(this, InsufficientWalletError.prototype);
  }
}

export function isInsufficientWalletError(
  error: unknown,
): error is InsufficientWalletError {
  return (
    error instanceof InsufficientWalletError ||
    (typeof error === 'object' &&
      error != null &&
      (error as { name?: string }).name === 'InsufficientWalletError')
  );
}

export async function getOrderPricingContext(orderId: string): Promise<{
  customerId: string | null;
  communityId: string | null;
  city: string | null;
}> {
  const { data, error } = await (supabase
    .from('orders') as ReturnType<typeof supabase.from>)
    .select('customer_id, community_id, communities(city)')
    .eq('id', orderId)
    .maybeSingle();

  if (error || !data) {
    if (error) console.warn('[Pickup] pricing context:', error.message);
    return { customerId: null, communityId: null, city: null };
  }

  const row = data as {
    customer_id: string;
    community_id: string | null;
    communities: { city: string | null } | null;
  };

  return {
    customerId: row.customer_id,
    communityId: row.community_id,
    city: row.communities?.city ?? null,
  };
}

/** Saved category tab order. Empty when the table is not migrated yet. */
export async function fetchGarmentCategoryOrder(): Promise<string[]> {
  const { data, error } = await supabase
    .from('garment_categories')
    .select('name, sort_order')
    .order('sort_order', { ascending: true })
    .order('name', { ascending: true });

  if (error) {
    console.warn('[Pickup] garment_categories unavailable:', error.message);
    return [];
  }

  return (data ?? []).map((row) => row.name);
}

export async function getGarmentCatalog(opts: {
  communityId: string;
  userId?: string | null;
  city?: string | null;
}): Promise<GarmentCatalogItem[]> {
  const { communityId, userId, city } = opts;

  const servicesQuery = () =>
    (supabase.from('services') as ReturnType<typeof supabase.from>);

  let { data: services, error } = await servicesQuery()
    .select('id, name, unit, garment_category, category, sort_order')
    .eq('is_active', true)
    .order('sort_order', { ascending: true })
    .order('name', { ascending: true });

  if (error && /sort_order/i.test(error.message ?? '')) {
    console.warn('[Pickup] sort_order unavailable:', error.message);
    const withCategory = await servicesQuery()
      .select('id, name, unit, garment_category, category')
      .eq('is_active', true)
      .order('name', { ascending: true });
    services = withCategory.data;
    error = withCategory.error;
  }

  if (error && /garment_category/i.test(error.message ?? '')) {
    console.warn('[Pickup] garment_category unavailable:', error.message);
    const fallback = await servicesQuery()
      .select('id, name, unit')
      .eq('is_active', true)
      .order('name', { ascending: true });
    services = fallback.data;
    error = fallback.error;
  }

  if (error || !services) {
    console.error('[Pickup] catalog error:', error);
    return [];
  }

  const rulesQuery = () =>
    (supabase.from('pricing_rules') as ReturnType<typeof supabase.from>);

  let { data: rules, error: rulesError } = await rulesQuery().select(
    'service_id, base_price, discount_price, estimated_days, extra_details_enabled, scope, city, community_id, user_id, effective_from',
  );

  if (rulesError && /extra_details_enabled/i.test(rulesError.message ?? '')) {
    console.warn('[Pickup] extra_details_enabled unavailable:', rulesError.message);
    const fallback = await rulesQuery().select(
      'service_id, base_price, discount_price, estimated_days, scope, city, community_id, user_id, effective_from',
    );
    rules = fallback.data;
    rulesError = fallback.error;
  }

  if (rulesError && /estimated_days/i.test(rulesError.message ?? '')) {
    console.warn('[Pickup] estimated_days unavailable:', rulesError.message);
    const fallback = await rulesQuery().select(
      'service_id, base_price, discount_price, scope, city, community_id, user_id, effective_from',
    );
    rules = fallback.data;
    rulesError = fallback.error;
  }

  if (rulesError && /discount_price/i.test(rulesError.message ?? '')) {
    console.warn('[Pickup] discount_price unavailable:', rulesError.message);
    const fallback = await rulesQuery().select(
      'service_id, base_price, scope, city, community_id, user_id, effective_from',
    );
    rules = fallback.data;
    rulesError = fallback.error;
  }

  if (rulesError) {
    console.error('[Pickup] pricing_rules error:', rulesError);
  }

  const priceMap = pickBestUnitPrices(
    ((rules as PricingRuleCandidate[] | null) ?? []).map((rule) => ({
      ...rule,
      scope: (rule.scope as PricingScope | null) ?? (rule.community_id ? 'community' : 'all'),
    })),
    { userId, communityId, city },
  );

  return (services as {
    id: string;
    name: string;
    unit?: string | null;
    garment_category?: string | null;
    category?: string | null;
    sort_order?: number | null;
  }[])
    .slice()
    .sort((a, b) => {
      const byOrder = Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0);
      if (byOrder !== 0) return byOrder;
      const byName = a.name.localeCompare(b.name);
      if (byName !== 0) return byName;
      return normalizeServiceLine(a.category).localeCompare(
        normalizeServiceLine(b.category),
      );
    })
    .map((service) => ({
      serviceId: service.id,
      name: service.name.trim(),
      unit: service.unit?.trim() || 'piece',
      unitPrice: priceMap.get(service.id)?.unitPrice ?? 0,
      estimatedDays: priceMap.get(service.id)?.estimatedDays ?? null,
      extraDetailsEnabled: priceMap.get(service.id)?.extraDetailsEnabled ?? false,
      garmentCategory: normalizeGarmentCategory(service.garment_category),
      serviceLine: normalizeServiceLine(service.category),
    }))
    .filter((item) => item.unitPrice > 0);
}

/**
 * Prefill Collect counters from the customer's estimate (if any).
 * Safe when migration 010 is not applied yet — returns empty counts.
 */
export async function getOrderEstimatePrefill(orderId: string): Promise<{
  counts: Record<string, number>;
  estimatedAmount: number | null;
  hasEstimate: boolean;
}> {
  const { data, error } = await (supabase
    .from('orders') as ReturnType<typeof supabase.from>)
    .select('estimated_amount, estimated_garments')
    .eq('id', orderId)
    .maybeSingle();

  if (error || !data) {
    // Column missing (migration not run) or order not found
    if (error) {
      console.warn('[Pickup] estimate prefill unavailable:', error.message);
    }
    return { counts: {}, estimatedAmount: null, hasEstimate: false };
  }

  const row = data as {
    estimated_amount: number | null;
    estimated_garments: EstimatedGarment[] | null;
  };

  const counts: Record<string, number> = {};
  for (const item of row.estimated_garments || []) {
    const id = item.service_id || item.serviceId;
    const qty = Number(item.quantity || 0);
    if (id && qty > 0) counts[id] = qty;
  }

  const hasEstimate = Object.keys(counts).length > 0;
  return {
    counts,
    estimatedAmount:
      row.estimated_amount != null ? Number(row.estimated_amount) : null,
    hasEstimate,
  };
}

/** Prefill from confirmed order_items (after collect / edit). */
export async function getOrderItemsPrefill(orderId: string): Promise<{
  counts: Record<string, number>;
  pieces: Record<string, GarmentExtraDetails[]>;
  hasItems: boolean;
}> {
  const itemsQuery = () =>
    (supabase.from('order_items') as ReturnType<typeof supabase.from>);

  let { data, error } = await itemsQuery()
    .select('service_id, quantity, extra_details')
    .eq('order_id', orderId);

  if (error && /extra_details/i.test(error.message ?? '')) {
    console.warn('[Pickup] extra_details unavailable:', error.message);
    const fallback = await itemsQuery()
      .select('service_id, quantity')
      .eq('order_id', orderId);
    data = fallback.data;
    error = fallback.error;
  }

  if (error || !data) {
    if (error) console.warn('[Pickup] items prefill:', error.message);
    return { counts: {}, pieces: {}, hasItems: false };
  }

  const counts: Record<string, number> = {};
  const pieces: Record<string, GarmentExtraDetails[]> = {};
  for (const row of data as {
    service_id: string;
    quantity: number;
    extra_details?: unknown;
  }[]) {
    if (!row.service_id || row.quantity <= 0) continue;
    const details = parseGarmentExtraDetails(row.extra_details);
    if (details) {
      const list = pieces[row.service_id] ?? [];
      const copies = Math.max(1, Math.floor(Number(row.quantity) || 1));
      for (let index = 0; index < copies; index += 1) list.push(details);
      pieces[row.service_id] = list;
      continue;
    }
    counts[row.service_id] = (counts[row.service_id] || 0) + row.quantity;
  }

  const hasItems = Object.keys(counts).length > 0 || Object.keys(pieces).length > 0;
  return { counts, pieces, hasItems };
}

export async function getOrderPickupDetails(orderId: string): Promise<{
  orderNumber: string;
  status: string;
  specialInstructions: string | null;
  estimatedAmount: number | null;
  customerName: string | null;
  customerPhone: string | null;
  tower: string | null;
}> {
  const { data, error } = await (supabase
    .from('orders') as ReturnType<typeof supabase.from>)
    .select(
      'order_number, status, special_instructions, estimated_amount, customer:customer_id (full_name, phone), address:address_id (tower)',
    )
    .eq('id', orderId)
    .maybeSingle();

  if (error || !data) {
    if (error) console.warn('[Pickup] order details:', error.message);
    return {
      orderNumber: '',
      status: '',
      specialInstructions: null,
      estimatedAmount: null,
      customerName: null,
      customerPhone: null,
      tower: null,
    };
  }

  const row = data as {
    order_number: string;
    status: string;
    special_instructions: string | null;
    estimated_amount: number | null;
    customer: { full_name: string | null; phone: string | null } | null;
    address: { tower: string | null } | null;
  };

  return {
    orderNumber: row.order_number,
    status: row.status,
    specialInstructions: row.special_instructions,
    estimatedAmount:
      row.estimated_amount != null ? Number(row.estimated_amount) : null,
    customerName: row.customer?.full_name?.trim() || null,
    customerPhone: row.customer?.phone?.trim() || null,
    tower: row.address?.tower?.trim() || null,
  };
}

async function buildPickupLineItems(
  orderId: string,
  communityId: string,
  items: PickupLineItem[],
): Promise<{
  subtotal: number;
  lineItems: {
    order_id: string;
    service_id: string;
    quantity: number;
    unit_price: number;
    extra_details: GarmentExtraDetails | null;
  }[];
  nameByService: Record<string, string>;
}> {
  const pricingCtx = await getOrderPricingContext(orderId);
  const catalog = await getGarmentCatalog({
    communityId: pricingCtx.communityId || communityId,
    userId: pricingCtx.customerId,
    city: pricingCtx.city,
  });
  const catalogById = Object.fromEntries(catalog.map((c) => [c.serviceId, c]));
  const priceByService = Object.fromEntries(catalog.map((c) => [c.serviceId, c.unitPrice]));
  const nameByService = Object.fromEntries(catalog.map((c) => [c.serviceId, c.name]));

  const lineItems: {
    order_id: string;
    service_id: string;
    quantity: number;
    unit_price: number;
    extra_details: GarmentExtraDetails | null;
  }[] = [];

  for (const item of items) {
    const catalogPrice = priceByService[item.serviceId] ?? 0;
    if (item.quantity <= 0 || catalogPrice <= 0) continue;
    if (item.extraDetails) {
      const copies = Math.max(1, Math.floor(item.quantity));
      for (let index = 0; index < copies; index += 1) {
        lineItems.push({
          order_id: orderId,
          service_id: item.serviceId,
          quantity: 1,
          unit_price: pieceUnitPrice(catalogPrice, item.extraDetails),
          extra_details: item.extraDetails,
        });
      }
      continue;
    }
    lineItems.push({
      order_id: orderId,
      service_id: item.serviceId,
      quantity: item.quantity,
      unit_price: catalogPrice,
      extra_details: null,
    });
  }

  if (lineItems.length === 0) {
    throw new Error('Add at least one garment');
  }

  const quantityByService = new Map<string, number>();
  for (const item of lineItems) {
    quantityByService.set(
      item.service_id,
      (quantityByService.get(item.service_id) ?? 0) + item.quantity,
    );
  }

  assertServiceQuantities(
    [...quantityByService].map(([serviceId, quantity]) => ({
      quantity,
      name: catalogById[serviceId]?.name,
      unit: catalogById[serviceId]?.unit,
    })),
  );

  const subtotal = lineItems.reduce(
    (sum, item) => sum + item.quantity * Number(item.unit_price),
    0,
  );

  return { subtotal, lineItems, nameByService };
}

function summedServiceLines(
  lineItems: { service_id: string; quantity: number }[],
  nameByService: Record<string, string>,
): { serviceId: string; name: string; quantity: number }[] {
  const map = new Map<string, { serviceId: string; name: string; quantity: number }>();
  for (const item of lineItems) {
    const current = map.get(item.service_id);
    if (current) {
      current.quantity += item.quantity;
      continue;
    }
    map.set(item.service_id, {
      serviceId: item.service_id,
      name: nameByService[item.service_id] || 'Garment',
      quantity: item.quantity,
    });
  }
  return [...map.values()];
}

async function writeOrderItems(
  orderId: string,
  lineItems: {
    order_id: string;
    service_id: string;
    quantity: number;
    unit_price: number;
    extra_details: GarmentExtraDetails | null;
  }[],
): Promise<void> {
  const itemsTable = () =>
    supabase.from('order_items') as ReturnType<typeof supabase.from>;

  const { data: existing, error: existingError } = await itemsTable()
    .select('id')
    .eq('order_id', orderId);

  if (existingError) throw new Error(existingError.message);

  const previousIds = ((existing ?? []) as { id: string }[]).map((row) => row.id);

  // Every row includes extra_details so a mix of plain lines and
  // per-piece lines is one valid insert. Null means the piece has no details.
  const rows = lineItems.map((item) => ({
    order_id: item.order_id,
    service_id: item.service_id,
    quantity: item.quantity,
    unit_price: item.unit_price,
    extra_details: item.extra_details,
  }));

  const { data: inserted, error: itemsError } = await itemsTable()
    .insert(rows)
    .select('id');

  if (itemsError) throw new Error(itemsError.message);

  if (previousIds.length === 0) return;

  const { error: deleteError } = await itemsTable().delete().in('id', previousIds);

  if (!deleteError) return;

  const newIds = ((inserted ?? []) as { id: string }[]).map((row) => row.id);
  if (newIds.length > 0) {
    const { error: rollbackError } = await itemsTable().delete().in('id', newIds);
    if (rollbackError) {
      throw new Error(
        `${deleteError.message} The new items could not be removed: ${rollbackError.message}`,
      );
    }
  }
  throw new Error(deleteError.message);
}

async function adjustWalletForPickupEdit(
  orderId: string,
  newAmount: number,
): Promise<void> {
  if (AUTH_PROVIDER === 'mock') return;

  const {
    data: { session },
  } = await supabase.auth.getSession();
  const accessToken = session?.access_token;
  if (!accessToken) {
    throw new Error('Session expired. Please sign in again and retry.');
  }

  let response: Response;
  try {
    response = await fetch(
      `${getApiBaseUrl()}/api/booking/adjust-pickup-payment`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ orderId, newAmount }),
      },
    );
  } catch (error) {
    throw new Error(
      error instanceof Error ? error.message : 'Could not update the wallet charge.',
    );
  }

  const body = (await response.json().catch(() => null)) as {
    success?: boolean;
    insufficient?: boolean;
    amount?: number;
    balance?: number;
    error?: string;
  } | null;

  if (body?.insufficient) {
    throw new InsufficientWalletError(
      Number(body.amount ?? newAmount),
      Number(body.balance ?? 0),
    );
  }

  if (!response.ok || body?.success === false) {
    throw new Error(body?.error || 'Could not update the wallet charge.');
  }
}

async function clearDeliverySlot(orderId: string): Promise<void> {
  const { error: rpcError } = await supabase.rpc('clear_order_delivery_slot', {
    p_order_id: orderId,
  });
  if (!rpcError) return;

  const { error: clearError } = await (supabase.from('orders') as ReturnType<
    typeof supabase.from
  >)
    .update({ delivery_slot_id: null })
    .eq('id', orderId);
  if (clearError) {
    throw new Error(clearError.message || 'Could not clear the delivery date.');
  }

  if (AUTH_PROVIDER === 'mock') return;

  try {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    const accessToken = session?.access_token;
    if (!accessToken) return;

    await fetch(`${getApiBaseUrl()}/api/rider/clear-delivery-slot`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ orderId }),
    });
  } catch {
    // Date is already cleared. Seat count can be released later.
  }
}

export async function confirmPickup(
  orderId: string,
  communityId: string,
  items: PickupLineItem[],
  options?: { deliverTomorrow?: boolean },
): Promise<void> {
  const riderId = await getRiderId();
  if (!riderId) throw new Error('Rider not authenticated');

  const attachedBoxes = await countActiveOrderBoxes(orderId);
  if (attachedBoxes < 1) {
    throw new Error('Attach at least one box before confirming pickup.');
  }

  const { data: orderBefore } = await (supabase
    .from('orders') as ReturnType<typeof supabase.from>)
    .select('estimated_amount, estimated_garments')
    .eq('id', orderId)
    .single();

  const estimatedAmount =
    orderBefore && (orderBefore as { estimated_amount: number | null }).estimated_amount != null
      ? Number((orderBefore as { estimated_amount: number | null }).estimated_amount)
      : null;
  const estimatedGarments =
    (orderBefore as { estimated_garments: EstimatedGarment[] | null } | null)
      ?.estimated_garments ?? null;

  const { subtotal, lineItems, nameByService } = await buildPickupLineItems(
    orderId,
    communityId,
    items,
  );

  await writeOrderItems(orderId, lineItems);

  const deliverTomorrow = options?.deliverTomorrow !== false;
  if (!deliverTomorrow) {
    await clearDeliverySlot(orderId);
  }
  const pickupStatus = deliverTomorrow ? 'picked_up' : 'picked_up_no_delivery';

  const { error: orderError } = await (supabase
    .from('orders') as ReturnType<typeof supabase.from>)
    .update({
      status: pickupStatus,
      subtotal,
      total_amount: subtotal,
    })
    .eq('id', orderId);

  if (orderError) throw new Error(orderError.message);

  const { note, metadata } = buildPickupDiffNote({
    estimatedAmount,
    finalAmount: subtotal,
    estimatedGarments,
    finalLines: summedServiceLines(lineItems, nameByService),
  });

  await (supabase.from('order_events') as ReturnType<typeof supabase.from>).insert({
    order_id: orderId,
    status: pickupStatus,
    note: deliverTomorrow
      ? note
      : `${note}\n\nDelivery date is not estimated.`,
    actor_id: AUTH_PROVIDER === 'mock' ? MOCK_RIDER_ID : riderId,
    metadata: deliverTomorrow
      ? metadata
      : { ...metadata, delivery_date: 'not_estimated' },
  });

  await (supabase
    .from('rider_jobs') as ReturnType<typeof supabase.from>)
    .update({ status: 'completed', completed_at: new Date().toISOString() })
    .eq('order_id', orderId)
    .eq('job_type', 'pickup');

  if (!deliverTomorrow) {
    clearJobsCache();
    return;
  }

  const { data: orderSlots } = await (supabase
    .from('orders') as ReturnType<typeof supabase.from>)
    .select('delivery_slot:delivery_slot_id (window_start, window_end)')
    .eq('id', orderId)
    .single();

  const deliverySlot = (orderSlots as {
    delivery_slot: { window_start: string; window_end: string } | null;
  } | null)?.delivery_slot;

  const { data: existingDelivery } = await (supabase
    .from('rider_jobs') as ReturnType<typeof supabase.from>)
    .select('id')
    .eq('order_id', orderId)
    .eq('job_type', 'delivery')
    .maybeSingle();

  if (!existingDelivery) {
    await (supabase.from('rider_jobs') as ReturnType<typeof supabase.from>).insert({
      order_id: orderId,
      rider_id: riderId,
      job_type: 'delivery',
      status: 'assigned',
      scheduled_start: deliverySlot?.window_start ?? null,
      scheduled_end: deliverySlot?.window_end ?? null,
    });
  }

  // Same-day (or overdue) delivery: go out for delivery immediately.
  // Next-day delivery stays picked_up until advance_orders_for_delivery_day runs.
  if (isDeliveryDayReached(deliverySlot?.window_start)) {
    await (supabase.from('orders') as ReturnType<typeof supabase.from>)
      .update({ status: 'out_for_delivery' })
      .eq('id', orderId);

    await (supabase.from('order_events') as ReturnType<typeof supabase.from>).insert({
      order_id: orderId,
      status: 'out_for_delivery',
      note: 'Delivery day — out for delivery',
      actor_id: AUTH_PROVIDER === 'mock' ? MOCK_RIDER_ID : riderId,
      metadata: {
        source: 'confirm_pickup_same_day',
        rider_id: riderId,
      },
    });
  }

  clearJobsCache();
}

/**
 * Correct garment counts after pickup.
 * Wallet is charged at delivery. An order already debited under the old
 * pickup charge has that debit moved to the new total.
 */
export async function updatePickupItems(
  orderId: string,
  communityId: string,
  items: PickupLineItem[],
): Promise<void> {
  const riderId = await getRiderId();
  if (!riderId) throw new Error('Rider not authenticated');

  const built = await buildPickupLineItems(orderId, communityId, items);
  const subtotal = Math.round(built.subtotal * 100) / 100;
  const { lineItems, nameByService } = built;
  await writeOrderItems(orderId, lineItems);

  const { error: orderError } = await (supabase
    .from('orders') as ReturnType<typeof supabase.from>)
    .update({
      subtotal,
      total_amount: subtotal,
    })
    .eq('id', orderId);

  if (orderError) throw new Error(orderError.message);

  await adjustWalletForPickupEdit(orderId, subtotal);

  const garmentCount = lineItems.reduce((s, l) => s + l.quantity, 0);
  const lines = summedServiceLines(lineItems, nameByService)
    .map((item) => `${item.quantity}× ${item.name}`)
    .join(', ');

  await (supabase.from('order_events') as ReturnType<typeof supabase.from>).insert({
    order_id: orderId,
    status: 'picked_up',
    note: `Pickup items updated\n\n${lines}\n\nAmount: ₹${subtotal}`,
    actor_id: AUTH_PROVIDER === 'mock' ? MOCK_RIDER_ID : riderId,
    metadata: {
      source: 'rider_edit_pickup_items',
      garment_count: garmentCount,
      final_amount: subtotal,
    },
  });

  clearJobsCache();
}

/**
 * Cancel a collected order and credit the pickup debit back to the wallet.
 * Adds one "Order cancelled" refund row. Does not rewrite the original debit.
 */
export async function cancelCollectedOrder(orderId: string): Promise<void> {
  const riderId = await getRiderId();
  if (!riderId) throw new Error('Rider not authenticated');

  if (AUTH_PROVIDER === 'mock') {
    const { error } = await (supabase.from('orders') as ReturnType<typeof supabase.from>)
      .update({ status: 'cancelled' })
      .eq('id', orderId);
    if (error) throw new Error(error.message);

    await (supabase.from('order_events') as ReturnType<typeof supabase.from>).insert({
      order_id: orderId,
      status: 'cancelled',
      note: 'Order cancelled',
      actor_id: MOCK_RIDER_ID,
      metadata: { source: 'rider_cancel_collected_order' },
    });

    await (supabase.from('rider_jobs') as ReturnType<typeof supabase.from>)
      .update({
        status: 'failed',
        failure_reason: 'Order cancelled',
        completed_at: new Date().toISOString(),
      })
      .eq('order_id', orderId)
      .eq('job_type', 'delivery')
      .in('status', ['assigned', 'in_progress']);

    clearJobsCache();
    return;
  }

  const {
    data: { session },
  } = await supabase.auth.getSession();
  const accessToken = session?.access_token;
  if (!accessToken) {
    throw new Error('Session expired. Please sign in again and retry.');
  }

  let response: Response;
  try {
    response = await fetch(
      `${getApiBaseUrl()}/api/booking/cancel-collected-order`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ orderId }),
      },
    );
  } catch (error) {
    throw new Error(
      error instanceof Error ? error.message : 'Could not cancel this order.',
    );
  }

  const body = (await response.json().catch(() => null)) as {
    success?: boolean;
    error?: string;
  } | null;

  if (!response.ok || body?.success === false) {
    throw new Error(body?.error || 'Could not cancel this order.');
  }

  clearJobsCache();
}

/** Delivery slot calendar day (IST) is today or earlier. */
function isDeliveryDayReached(windowStart: string | null | undefined): boolean {
  if (!windowStart) return false;
  const slotDay = new Date(windowStart).toLocaleDateString('en-CA', {
    timeZone: 'Asia/Kolkata',
  });
  const today = new Date().toLocaleDateString('en-CA', {
    timeZone: 'Asia/Kolkata',
  });
  return slotDay <= today;
}
