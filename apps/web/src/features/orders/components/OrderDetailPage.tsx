'use client';

import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';

import { Badge, Button, Card, DetailBackLink, Loader } from '@/components';
import { ADMIN_ROUTES } from '@/constants/routes';
import { trpc } from '@/lib/trpc';
import type { OrderStatus } from '@ironcloud/db';
import { formatCurrency, formatOrderStatus, formatRelativeTime, getOrderStatusBadge } from '@/utils/format';
import { formatExtraDetailsSummary, formatServiceDisplayName, parseGarmentExtraDetails } from '@ironcloud/db';

import { fetchOrderById, fetchOrderEvents, fetchOrderRefundContext, fetchDeliveryCollections, type DeliveryCollectionRecord, type OrderRefundRecord } from '../services/orders.service';
import { OrderRefundCard } from './OrderRefundCard';

import pageStyles from '@/styles/pages.module.css';
import detailStyles from './OrderDetailPage.module.css';

const STATUS_OPTIONS: OrderStatus[] = [
  'booked',
  'pickup_assigned',
  'pickup_in_progress',
  'picked_up',
  'picked_up_no_delivery',
  'warehouse_received',
  'sorting',
  'ironing',
  'quality_check',
  'packed',
  'ready_for_delivery',
  'delivery_assigned',
  'out_for_delivery',
  'delivered',
  'completed',
  'rated',
  'cancelled',
  'failed',
];

function paymentLabel(method: string | null | undefined): string {
  if (method === 'wallet') return 'Wallet';
  if (method === 'razorpay_direct') return 'Razorpay';
  if (method === 'split') return 'Split (wallet + scanner)';
  return method || '—';
}

type CollectedItem = {
  id: string;
  name: string;
  quantity: number;
  lineTotal: number;
  extra: string;
};

function collectedItems(raw: unknown): CollectedItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((row, index) => {
    if (!row || typeof row !== 'object') return [];
    const item = row as {
      id?: unknown;
      quantity?: unknown;
      unit_price?: unknown;
      extra_details?: unknown;
      services?: unknown;
    };
    const service = Array.isArray(item.services) ? item.services[0] : item.services;
    const serviceRow =
      service && typeof service === 'object'
        ? (service as { name?: unknown; category?: unknown })
        : null;
    const name =
      typeof serviceRow?.name === 'string' && serviceRow.name.trim()
        ? serviceRow.name
        : 'Item';
    const category = typeof serviceRow?.category === 'string' ? serviceRow.category : null;
    const quantity = Number(item.quantity ?? 0);
    const unitPrice = Number(item.unit_price ?? 0);
    const safeQty = Number.isFinite(quantity) ? quantity : 0;
    const safePrice = Number.isFinite(unitPrice) ? unitPrice : 0;
    const details = parseGarmentExtraDetails(item.extra_details);
    return [
      {
        id: typeof item.id === 'string' ? item.id : `item-${index}`,
        name: formatServiceDisplayName(name, category),
        quantity: safeQty,
        lineTotal: safeQty * safePrice,
        extra: details ? formatExtraDetailsSummary(details) : '—',
      },
    ];
  });
}

export const OrderDetailPage = () => {
  const params = useParams();
  const orderId = params.id as string;
  const [order, setOrder] = useState<Awaited<ReturnType<typeof fetchOrderById>>['data']>(null);
  const [events, setEvents] = useState<Awaited<ReturnType<typeof fetchOrderEvents>>>([]);
  const [refunds, setRefunds] = useState<OrderRefundRecord[]>([]);
  const [collections, setCollections] = useState<DeliveryCollectionRecord[]>([]);
  const [collectionError, setCollectionError] = useState<string | null>(null);
  const [debitedAmount, setDebitedAmount] = useState(0);
  const [refundLoadError, setRefundLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [note, setNote] = useState('');
  const [selectedStatus, setSelectedStatus] = useState<OrderStatus | ''>('');

  const addNoteMutation = trpc.orders.addNote.useMutation();
  const cancelMutation = trpc.orders.cancel.useMutation();
  const updateStatusMutation = trpc.orders.updateStatus.useMutation();
  const advanceDeliveryMutation = trpc.orders.advanceDeliveryDay.useMutation();

  const load = async () => {
    setLoading(true);
    const [orderRes, eventsRes, refundRes, collectionRes] = await Promise.all([
      fetchOrderById(orderId),
      fetchOrderEvents(orderId),
      fetchOrderRefundContext(orderId),
      fetchDeliveryCollections(orderId),
    ]);
    setOrder(orderRes.data);
    setEvents(eventsRes);
    setRefunds(refundRes.refunds);
    setDebitedAmount(refundRes.debitedAmount);
    setRefundLoadError(refundRes.error);
    setCollections(collectionRes.rows);
    setCollectionError(collectionRes.error);
    if (orderRes.data?.status) {
      setSelectedStatus(orderRes.data.status);
    }
    setLoading(false);
  };

  useEffect(() => { load(); }, [orderId]);

  if (loading) return <Loader fullPage />;
  if (!order) {
    return (
      <div>
        <DetailBackLink href={ADMIN_ROUTES.orders} label="Back to Orders" />
        <div>Order not found</div>
      </div>
    );
  }

  const customer = order.profiles as { full_name: string; phone: string } | null;
  const community = order.communities as { name: string; city: string } | null;
  const address = order.addresses as { flat_number: string; tower: string } | null;
  const items = collectedItems(order.order_items);

  const statusUnchanged = !selectedStatus || selectedStatus === order.status;
  const statusUpdating = updateStatusMutation.isPending;

  const handleUpdateStatus = () => {
    if (!selectedStatus || selectedStatus === order.status) return;
    updateStatusMutation.mutate(
      {
        orderId,
        status: selectedStatus,
        note: note.trim() || undefined,
      },
      {
        onSuccess: () => {
          setNote('');
          load();
        },
      },
    );
  };

  return (
    <div>
      <DetailBackLink href={ADMIN_ROUTES.orders} label="Back to Orders" />
      <div className={pageStyles.detailGrid}>
        <div>
          <Card title={`Order ${order.order_number}`}>
            <div className={detailStyles.statusRow}>
              <Badge variant={getOrderStatusBadge(order.status)}>{formatOrderStatus(order.status)}</Badge>
              <span>{formatCurrency(Number(order.total_amount))}</span>
            </div>
            <p><strong>Customer:</strong> {customer?.full_name} ({customer?.phone})</p>
            <p><strong>Community:</strong> {community?.name}, {community?.city}</p>
            <p><strong>Address:</strong> {address?.tower} - {address?.flat_number}</p>
            <p><strong>Payment:</strong> {paymentLabel(order.payment_method)}</p>
            {collectionError ? <p>{collectionError}</p> : null}
            {collections.map((collection) => (
              <p key={collection.id}>
                <strong>Collection:</strong> {formatCurrency(Number(collection.wallet_amount))} wallet
                {' + '}
                {formatCurrency(Number(collection.qr_amount))} scanner
                {' · '}
                {collection.status}
                {collection.razorpay_payment_id ? ` · ${collection.razorpay_payment_id}` : ''}
              </p>
            ))}
            {order.special_instructions && <p><strong>Instructions:</strong> {order.special_instructions}</p>}
            {order.admin_notes && <p><strong>Admin Notes:</strong> {order.admin_notes}</p>}
          </Card>

          <Card title="Items" className={detailStyles.itemsCard}>
            {items.length === 0 ? (
              <p>No garments collected yet.</p>
            ) : (
              <div className={detailStyles.itemList}>
                <div className={`${detailStyles.itemRow} ${detailStyles.itemHead}`}>
                  <span>Item</span>
                  <span>Qty</span>
                  <span>Price</span>
                  <span>Extra details</span>
                </div>
                {items.map((item) => (
                  <div key={item.id} className={detailStyles.itemRow}>
                    <span className={detailStyles.itemName}>{item.name}</span>
                    <span>
                      <span className={detailStyles.qtyLabel}>Qty </span>
                      {item.quantity}
                    </span>
                    <span>{formatCurrency(item.lineTotal)}</span>
                    <span className={detailStyles.itemExtra}>{item.extra}</span>
                  </div>
                ))}
              </div>
            )}
          </Card>

          <OrderRefundCard
            orderId={orderId}
            orderNumber={String(order.order_number ?? '')}
            customerName={customer?.full_name?.trim() || 'the customer'}
            paymentStatus={typeof order.payment_status === 'string' ? order.payment_status : null}
            totalAmount={Number(order.total_amount ?? 0)}
            debitedAmount={debitedAmount}
            items={order.order_items}
            refunds={refunds}
            loadError={refundLoadError}
            onRefunded={load}
          />

          <Card title="Timeline">
            <ul className={pageStyles.timeline}>
              {events.map((e) => (
                <li key={e.id} className={pageStyles.timelineItem}>
                  <Badge variant={getOrderStatusBadge(e.status)}>{formatOrderStatus(e.status)}</Badge>
                  {e.note && <p>{e.note}</p>}
                  <div className={pageStyles.timelineTime}>{formatRelativeTime(e.created_at)}</div>
                </li>
              ))}
            </ul>
          </Card>
        </div>

        <div>
          <Card title="Actions">
            <div className={detailStyles.actions}>
              <div className={detailStyles.statusControl}>
                <label htmlFor="order-status" className={detailStyles.statusLabel}>
                  Update status
                </label>
                <select
                  id="order-status"
                  className={pageStyles.select}
                  value={selectedStatus}
                  onChange={(e) => setSelectedStatus(e.target.value as OrderStatus)}
                  aria-label="Select order status"
                >
                  {STATUS_OPTIONS.map((status) => (
                    <option key={status} value={status}>
                      {formatOrderStatus(status)}
                    </option>
                  ))}
                </select>
                <Button
                  variant="secondary"
                  onClick={handleUpdateStatus}
                  disabled={statusUnchanged || statusUpdating}
                >
                  {statusUpdating ? 'Updating…' : 'Update Status'}
                </Button>
              </div>

              <textarea
                className={detailStyles.noteInput}
                rows={3}
                placeholder="Add admin note (optional for status update)..."
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
              <Button
                onClick={() => addNoteMutation.mutate({ orderId, note }, { onSuccess: () => { setNote(''); load(); } })}
                disabled={!note || addNoteMutation.isPending}
              >
                Add Note
              </Button>
              <Button
                variant="secondary"
                onClick={() =>
                  advanceDeliveryMutation.mutate(undefined, {
                    onSuccess: (res) => {
                      window.alert(
                        res.advanced > 0
                          ? `Advanced ${res.advanced} order(s) to out for delivery.`
                          : 'No orders were eligible to advance.',
                      );
                      load();
                    },
                    onError: (err) => {
                      window.alert(err.message || 'Failed to advance delivery day orders.');
                    },
                  })
                }
                disabled={advanceDeliveryMutation.isPending}
              >
                {advanceDeliveryMutation.isPending
                  ? 'Running…'
                  : 'Run delivery day advance'}
              </Button>
              <Button
                variant="danger"
                onClick={() => cancelMutation.mutate({ orderId, reason: 'Admin cancelled' }, { onSuccess: load })}
                disabled={cancelMutation.isPending || order.status === 'cancelled'}
              >
                Cancel Order
              </Button>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
};
