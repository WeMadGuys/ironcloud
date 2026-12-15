'use client';

import {
  mdiAlertCircleOutline,
  mdiCash,
  mdiCashRefund,
  mdiFileDocumentOutline,
  mdiWallet,
} from '@mdi/js';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';

import {
  Button,
  Card,
  Loader,
  MultiLineChart,
  StatCard,
  StatCardIcon,
  StatusDonutChart,
  Table,
} from '@/components';
import {
  fetchCommunityOptions,
  type CommunityOption,
} from '@/features/communities/services/communities.service';
import {
  DASHBOARD_DATE_PRESET_OPTIONS,
  dateRangeKey,
  type OrderDatePreset,
} from '@/features/orders/utils/datePresets';
import {
  exportCollectionsCSV,
  fetchFinanceBundle,
  resolveFinanceRange,
} from '../services/finance.service';
import { formatCurrency, formatOrderStatus, getOrderStatusBadge } from '@/utils/format';
import { Badge } from '@/components/Badge/Badge';
import type { OrderStatus } from '@ironcloud/db';

import { DeliveryUpiQrCard } from './DeliveryUpiQrCard';

import pageStyles from '@/styles/pages.module.css';
import styles from './FinancePage.module.css';

export const FinancePage = () => {
  const [datePreset, setDatePreset] = useState<OrderDatePreset>('this_month');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [communityId, setCommunityId] = useState('');
  const [communities, setCommunities] = useState<CommunityOption[]>([]);

  const rangeKey = dateRangeKey(datePreset, customFrom, customTo);
  const dateRange = useMemo(
    () => resolveFinanceRange(datePreset, customFrom, customTo),
    [datePreset, customFrom, customTo],
  );

  const rangeLabel =
    DASHBOARD_DATE_PRESET_OPTIONS.find((o) => o.value === datePreset)?.label ?? 'Selected range';

  useEffect(() => {
    void fetchCommunityOptions().then(setCommunities);
  }, []);

  const customPending = datePreset === 'custom' && !customFrom && !customTo;

  const { data, isLoading, isFetching } = useQuery({
    queryKey: ['admin-finance', rangeKey, communityId || 'all'],
    queryFn: () => fetchFinanceBundle(dateRange, communityId || undefined),
    staleTime: 45_000,
    enabled: datePreset !== 'custom' || Boolean(customFrom || customTo),
  });

  const handleExport = () => {
    if (!data) return;
    const csv = exportCollectionsCSV(data.collections);
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `collections-${rangeKey}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if ((isLoading && !data) || (!data && !customPending)) return <Loader />;

  if (customPending || !data) {
    return (
      <div className={pageStyles.filters}>
        <select
          className={pageStyles.select}
          value={datePreset}
          onChange={(e) => setDatePreset(e.target.value as OrderDatePreset)}
          aria-label="Finance date range"
        >
          {DASHBOARD_DATE_PRESET_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <p>Select a custom date range to load finance metrics.</p>
      </div>
    );
  }

  const { kpis } = data;

  return (
    <div style={{ opacity: isFetching && !isLoading ? 0.85 : 1 }}>
      <div className={pageStyles.filters}>
        <select
          className={pageStyles.select}
          value={datePreset}
          onChange={(e) => setDatePreset(e.target.value as OrderDatePreset)}
          aria-label="Finance date range"
        >
          {DASHBOARD_DATE_PRESET_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        {datePreset === 'custom' ? (
          <>
            <input
              type="date"
              className={pageStyles.select}
              value={customFrom}
              onChange={(e) => setCustomFrom(e.target.value)}
              aria-label="Custom from date"
            />
            <input
              type="date"
              className={pageStyles.select}
              value={customTo}
              onChange={(e) => setCustomTo(e.target.value)}
              aria-label="Custom to date"
            />
          </>
        ) : null}
        <select
          className={pageStyles.select}
          value={communityId}
          onChange={(e) => setCommunityId(e.target.value)}
          aria-label="Filter by community"
        >
          <option value="">All communities</option>
          {communities.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <Button variant="secondary" onClick={handleExport}>
          Export CSV
        </Button>
      </div>

      <div className={styles.kpiGrid}>
        <StatCard
          label="Payment collected"
          value={formatCurrency(kpis.paymentCollected)}
          icon={<StatCardIcon path={mdiCash} />}
          iconVariant="success"
          trend={{
            direction: 'neutral',
            value: `Wallet ${formatCurrency(kpis.walletCollected)} · QR ${formatCurrency(kpis.qrCollected)}`,
          }}
        />
        <StatCard
          label="Net collected"
          value={formatCurrency(kpis.netCollected)}
          icon={<StatCardIcon path={mdiCash} color="var(--ic-status-info)" />}
          iconVariant="info"
          trend={{ direction: 'neutral', value: 'After refunds in range' }}
        />
        <StatCard
          label="Refunds"
          value={formatCurrency(kpis.refunds)}
          icon={<StatCardIcon path={mdiCashRefund} />}
          iconVariant="warning"
        />
        <StatCard
          label="Billed"
          value={formatCurrency(kpis.billed)}
          icon={<StatCardIcon path={mdiFileDocumentOutline} />}
          iconVariant="accent"
          trend={{ direction: 'neutral', value: 'Orders created in range' }}
        />
        <StatCard
          label="Outstanding"
          value={formatCurrency(kpis.outstanding)}
          icon={<StatCardIcon path={mdiAlertCircleOutline} color="var(--ic-status-warning)" />}
          iconVariant="warning"
          trend={{
            direction: 'neutral',
            value: `Unpaid ${formatCurrency(kpis.outstandingUnpaid)} · Insufficient ${formatCurrency(kpis.outstandingInsufficient)}`,
          }}
        />
        <StatCard
          label="Wallet float"
          value={formatCurrency(kpis.walletFloat)}
          icon={<StatCardIcon path={mdiWallet} />}
          iconVariant="purple"
          trend={{ direction: 'neutral', value: 'Current customer balances' }}
        />
      </div>

      <div className={styles.chartsRow}>
        <Card title="Daily collected" action={{ label: rangeLabel }}>
          <MultiLineChart
            data={data.dailyCollected}
            series={[
              { key: 'wallet', label: 'Wallet', color: 'var(--ic-chart-1)' },
              { key: 'qr', label: 'UPI (QR)', color: 'var(--ic-chart-2)' },
            ]}
          />
        </Card>
        <Card title="Payment mix (billed in range)">
          {data.paymentMix.length > 0 ? (
            <StatusDonutChart data={data.paymentMix} />
          ) : (
            <p>No billed orders in this range.</p>
          )}
        </Card>
      </div>

      <div className={styles.tablesStack}>
        <DeliveryUpiQrCard />

        <Card title="Collections in range">
          <Table
            columns={[
              { key: 'order', header: 'Order', render: (r) => r.orderNumber },
              { key: 'customer', header: 'Customer', render: (r) => r.customerName },
              { key: 'community', header: 'Community', render: (r) => r.communityName },
              {
                key: 'wallet',
                header: 'Wallet',
                render: (r) => formatCurrency(r.walletAmount),
              },
              { key: 'qr', header: 'QR', render: (r) => formatCurrency(r.qrAmount) },
              { key: 'total', header: 'Total', render: (r) => formatCurrency(r.total) },
              {
                key: 'paid',
                header: 'Paid at',
                render: (r) =>
                  r.paidAt ? new Date(r.paidAt).toLocaleString() : '—',
              },
            ]}
            data={data.collections.slice(0, 100)}
            keyExtractor={(r) => r.orderId}
          />
        </Card>

        <Card title="Open bills" action={{ label: 'Current snapshot' }}>
          <Table
            columns={[
              {
                key: 'order',
                header: 'Order',
                render: (r) => (
                  <a href={`/admin/orders/${r.id}`}>{r.order_number}</a>
                ),
              },
              {
                key: 'status',
                header: 'Status',
                render: (r) => (
                  <Badge variant={getOrderStatusBadge(r.status as OrderStatus)}>
                    {formatOrderStatus(r.status)}
                  </Badge>
                ),
              },
              {
                key: 'payment',
                header: 'Payment',
                render: (r) => r.payment_status.replace(/_/g, ' '),
              },
              {
                key: 'amount',
                header: 'Amount',
                render: (r) => formatCurrency(Number(r.total_amount)),
              },
            ]}
            data={data.openBills}
            keyExtractor={(r) => r.id}
          />
        </Card>

        <Card title="Refunds in range">
          <Table
            columns={[
              { key: 'order', header: 'Order', render: (r) => r.orderNumber },
              { key: 'amount', header: 'Amount', render: (r) => formatCurrency(r.amount) },
              { key: 'kind', header: 'Kind', render: (r) => r.kind },
              { key: 'desc', header: 'Description', render: (r) => r.description },
              {
                key: 'date',
                header: 'Date',
                render: (r) => new Date(r.createdAt).toLocaleString(),
              },
            ]}
            data={data.refunds}
            keyExtractor={(r) => r.id}
          />
        </Card>
      </div>
    </div>
  );
};