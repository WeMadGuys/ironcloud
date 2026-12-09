'use client';

import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';

import { Badge, Button, Card, CreateEntityModal, Loader } from '@/components';
import { useToast } from '@/components/Toast/ToastProvider';
import { formatCurrency, formatOrderStatus, getOrderStatusBadge } from '@/utils/format';
import type { OrderStatus } from '@ironcloud/db';

import { fetchCustomerById, fetchCustomerStats } from '../services/customer.service';

import formStyles from '@/styles/form.module.css';
import pageStyles from '@/styles/pages.module.css';

type WalletReason = 'recharge' | 'gift' | 'coupon' | 'others';

const REASONS: { id: WalletReason; label: string }[] = [
  { id: 'recharge', label: 'Wallet recharge' },
  { id: 'gift', label: 'Gift' },
  { id: 'coupon', label: 'Coupon' },
  { id: 'others', label: 'Others' },
];

type WalletTxn = {
  id?: string;
  type: string;
  amount: number;
  description?: string | null;
  created_at: string;
};

const emptyAddForm = () => ({
  amount: '',
  reason: 'recharge' as WalletReason,
  razorpayPaymentId: '',
  couponCode: '',
  note: '',
});

export const CustomerDetailPage = () => {
  const params = useParams();
  const customerId = params.id as string;
  const { toast } = useToast();
  const [data, setData] = useState<Awaited<ReturnType<typeof fetchCustomerById>> | null>(null);
  const [stats, setStats] = useState<Awaited<ReturnType<typeof fetchCustomerStats>> | null>(null);
  const [tab, setTab] = useState('orders');
  const [loading, setLoading] = useState(true);
  const [addOpen, setAddOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [form, setForm] = useState(emptyAddForm);

  const load = useCallback(async () => {
    const [nextData, nextStats] = await Promise.all([
      fetchCustomerById(customerId),
      fetchCustomerStats(customerId),
    ]);
    setData(nextData);
    setStats(nextStats);
  }, [customerId]);

  useEffect(() => {
    let active = true;
    Promise.all([fetchCustomerById(customerId), fetchCustomerStats(customerId)]).then(([d, s]) => {
      if (!active) return;
      setData(d);
      setStats(s);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [customerId]);

  const closeAdd = () => {
    if (submitting) return;
    setAddOpen(false);
    setForm(emptyAddForm());
  };

  const submitAdd = async () => {
    const amount = Number(form.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      toast('Enter an amount greater than 0', 'error');
      return;
    }
    if (form.reason === 'others' && !form.note.trim()) {
      toast('Enter a note for Others', 'error');
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch('/api/admin/wallet/add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerId,
          amount,
          reason: form.reason,
          razorpayPaymentId: form.reason === 'recharge' ? form.razorpayPaymentId.trim() : null,
          couponCode: form.reason === 'recharge' ? form.couponCode.trim() : null,
          note: form.reason === 'recharge' ? null : form.note.trim(),
        }),
      });
      const body = (await response.json().catch(() => null)) as {
        error?: string;
        balance?: number;
        bonus?: number;
        description?: string;
      } | null;
      if (!response.ok || !body || body.error) {
        toast(body?.error || 'Could not add wallet amount', 'error');
        return;
      }
      const bonus = Number(body.bonus ?? 0);
      const bonusText = bonus > 0 ? ` Coupon bonus ${formatCurrency(bonus)}.` : '';
      toast(
        `${body.description || 'Amount added'}. Balance ${formatCurrency(Number(body.balance ?? 0))}.${bonusText}`,
        'success',
      );
      setAddOpen(false);
      setForm(emptyAddForm());
      setTab('wallet');
      await load();
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Could not add wallet amount', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) return <Loader fullPage />;
  if (!data?.profile) return <div>Customer not found</div>;

  const tabs = ['orders', 'wallet', 'addresses', 'subscriptions', 'support'];
  const transactions = (data.wallet?.wallet_transactions as WalletTxn[] | null | undefined) ?? [];

  return (
    <div>
      <div className={pageStyles.statsGrid}>
        <div className={pageStyles.statBox}><div className={pageStyles.statValue}>{formatCurrency(stats?.ltv ?? 0)}</div><div className={pageStyles.statLabel}>Lifetime Value</div></div>
        <div className={pageStyles.statBox}><div className={pageStyles.statValue}>{stats?.orderCount ?? 0}</div><div className={pageStyles.statLabel}>Total Orders</div></div>
        <div className={pageStyles.statBox}><div className={pageStyles.statValue}>{formatCurrency(stats?.aov ?? 0)}</div><div className={pageStyles.statLabel}>Avg Order Value</div></div>
        <div className={pageStyles.statBox}><div className={pageStyles.statValue}>{formatCurrency(Number(data.wallet?.balance ?? 0))}</div><div className={pageStyles.statLabel}>Wallet Balance</div></div>
      </div>

      <Card title={data.profile.full_name ?? 'Customer'}>
        <p>Phone: {data.profile.phone}</p>
        <p>Email: {data.profile.email ?? '—'}</p>
      </Card>

      <div className={pageStyles.tabs}>
        {tabs.map((t) => (
          <button key={t} type="button" className={`${pageStyles.tab} ${tab === t ? pageStyles.tabActive : ''}`} onClick={() => setTab(t)}>
            {t.charAt(0).toUpperCase() + t.slice(1)}
          </button>
        ))}
      </div>

      {tab === 'orders' && (
        <ul>
          {data.orders.map((o) => (
            <li key={o.id}><a href={`/admin/orders/${o.id}`}>{o.order_number}</a> — <Badge variant={getOrderStatusBadge(o.status as OrderStatus)}>{formatOrderStatus(o.status)}</Badge> — {formatCurrency(Number(o.total_amount))}</li>
          ))}
        </ul>
      )}
      {tab === 'wallet' && (
        <div>
          <div className={pageStyles.filters}>
            <p>Balance: {formatCurrency(Number(data.wallet?.balance ?? 0))}</p>
            <div className={pageStyles.filtersAction}>
              <Button onClick={() => setAddOpen(true)} disabled={!data.wallet}>
                Add Amount to Wallet
              </Button>
            </div>
          </div>
          {!data.wallet ? <p>No wallet for this customer.</p> : null}
          {transactions.length === 0 ? <p>No wallet transactions yet.</p> : null}
          {transactions.map((txn) => (
            <p key={txn.id ?? `${txn.created_at}-${txn.amount}`}>
              {txn.description?.trim() || txn.type}: {formatCurrency(Number(txn.amount))}
            </p>
          ))}
        </div>
      )}
      {tab === 'addresses' && data.addresses.map((a) => {
        const community = a.communities as { name: string } | null;
        return <p key={a.id}>{community?.name} — {a.tower}-{a.flat_number}</p>;
      })}
      {tab === 'subscriptions' && (data.subscriptions.length ? data.subscriptions.map((s) => <p key={s.id}>{s.plan_name} — {s.status}</p>) : <p>No subscriptions</p>)}
      {tab === 'support' && (data.tickets.length ? data.tickets.map((t) => <p key={t.id}>{t.category} — {t.status}</p>) : <p>No tickets</p>)}

      <CreateEntityModal
        open={addOpen}
        onClose={closeAdd}
        title="Add Amount to Wallet"
        onSubmit={() => void submitAdd()}
        submitLabel="Add amount"
        submitting={submitting}
      >
        <div className={formStyles.stack}>
          <div className={formStyles.field}>
            <label className={formStyles.label} htmlFor="wallet-add-amount">
              Amount (₹) *
            </label>
            <input
              id="wallet-add-amount"
              className={formStyles.input}
              type="number"
              min={1}
              step="any"
              inputMode="decimal"
              value={form.amount}
              onChange={(event) => setForm((current) => ({ ...current, amount: event.target.value }))}
            />
          </div>

          <div className={formStyles.field}>
            <span className={formStyles.label}>Reason *</span>
            <div className={formStyles.checkRow}>
              {REASONS.map((reason) => (
                <label key={reason.id} className={formStyles.checkLabel}>
                  <input
                    type="radio"
                    name="wallet-add-reason"
                    checked={form.reason === reason.id}
                    onChange={() => setForm((current) => ({ ...current, reason: reason.id }))}
                  />
                  {reason.label}
                </label>
              ))}
            </div>
          </div>

          {form.reason === 'recharge' ? (
            <>
              <p className={formStyles.hint}>
                Same result as a customer Razorpay top-up, including a coupon and referral when they apply. Use this when the customer paid but the wallet did not load.
              </p>
              <div className={formStyles.field}>
                <label className={formStyles.label} htmlFor="wallet-add-payment">
                  Razorpay payment ID
                </label>
                <input
                  id="wallet-add-payment"
                  className={formStyles.input}
                  value={form.razorpayPaymentId}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, razorpayPaymentId: event.target.value }))
                  }
                  placeholder="Optional, if the payment already succeeded"
                  autoComplete="off"
                />
              </div>
              <div className={formStyles.field}>
                <label className={formStyles.label} htmlFor="wallet-add-coupon">
                  Coupon code
                </label>
                <input
                  id="wallet-add-coupon"
                  className={formStyles.input}
                  value={form.couponCode}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, couponCode: event.target.value }))
                  }
                  placeholder="Optional wallet coupon"
                  autoComplete="off"
                />
              </div>
            </>
          ) : (
            <div className={formStyles.field}>
              <label className={formStyles.label} htmlFor="wallet-add-note">
                Note{form.reason === 'others' ? ' *' : ''}
              </label>
              <input
                id="wallet-add-note"
                className={formStyles.input}
                value={form.note}
                maxLength={200}
                onChange={(event) => setForm((current) => ({ ...current, note: event.target.value }))}
                placeholder={form.reason === 'others' ? 'Why this amount is being added' : 'Optional'}
              />
            </div>
          )}
        </div>
      </CreateEntityModal>
    </div>
  );
};
