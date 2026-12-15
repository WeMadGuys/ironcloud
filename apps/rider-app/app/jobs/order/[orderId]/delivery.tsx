import { MaterialCommunityIcons } from '@expo/vector-icons';
import {
  listServiceLineChoices,
  normalizeGarmentCategory,
  normalizeServiceLine,
  serviceLineLabel,
  type BoxScanResult,
  type OrderBoxRow,
} from '@ironcloud/db';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { colors, radius, spacing, typographyScale } from '@ironcloud/ui';

import { FailStopButton } from '../../../../src/features/jobs/components/FailStopButton';
import { StopSummary } from '../../../../src/features/jobs/components/StopSummary';
import { DeliveryPaymentSheet } from '../../../../src/features/jobs/components/DeliveryPaymentSheet';
import { BoxDetailsCard } from '../../../../src/features/jobs/components/BoxDetailsCard';
import { BoxQrScanner } from '../../../../src/features/jobs/components/BoxQrScanner';
import { AUTH_PROVIDER } from '../../../../src/config/auth';
import {
  getOrderBoxes,
  releaseBoxFromOrder,
  resolveBoxScan,
} from '../../../../src/features/jobs/services/box.service';
import {
  confirmDelivery,
  getDeliveryItems,
  isInsufficientDeliveryWalletError,
  markOrderDelivered,
  type DeliveryItem,
} from '../../../../src/features/jobs/services/delivery.service';
import { getOrderPickupDetails } from '../../../../src/features/jobs/services/pickup.service';

type ItemLine = {
  key: string;
  quantity: number;
  garmentName: string;
  subcategory: string;
};

type ItemGroup = {
  key: string;
  title: string;
  lines: ItemLine[];
};

function groupDeliveryItems(items: DeliveryItem[]): ItemGroup[] {
  const byService = new Map<
    string,
    Map<string, { garmentName: string; subcategory: string; quantity: number }>
  >();

  for (const item of items) {
    if (item.quantity <= 0) continue;
    const serviceId = normalizeServiceLine(item.serviceLine);
    const garmentName = item.garmentName.trim() || 'Garment';
    const subcategory = normalizeGarmentCategory(item.garmentCategory);
    const mergeKey = `${garmentName.toLowerCase()}\0${subcategory.toLowerCase()}`;
    let lines = byService.get(serviceId);
    if (!lines) {
      lines = new Map();
      byService.set(serviceId, lines);
    }
    const current = lines.get(mergeKey);
    if (current) {
      current.quantity += item.quantity;
      continue;
    }
    lines.set(mergeKey, { garmentName, subcategory, quantity: item.quantity });
  }

  return listServiceLineChoices(byService.keys(), false).map((serviceId) => {
    const merged = [...(byService.get(serviceId)?.values() ?? [])].sort((a, b) => {
      const byName = a.garmentName.localeCompare(b.garmentName);
      if (byName !== 0) return byName;
      return a.subcategory.localeCompare(b.subcategory);
    });
    return {
      key: serviceId,
      title: serviceLineLabel(serviceId),
      lines: merged.map((line) => ({
        key: `${serviceId}-${line.garmentName}-${line.subcategory}`,
        quantity: line.quantity,
        garmentName: line.garmentName,
        subcategory: line.subcategory,
      })),
    };
  });
}

export default function DeliveryScreen() {
  const router = useRouter();
  const { orderId, flat } = useLocalSearchParams<{ orderId: string; flat?: string }>();

  const [items, setItems] = useState<DeliveryItem[]>([]);
  const [customerName, setCustomerName] = useState<string | null>(null);
  const [customerPhone, setCustomerPhone] = useState<string | null>(null);
  const [specialInstructions, setSpecialInstructions] = useState<string | null>(null);
  const [orderBoxes, setOrderBoxes] = useState<OrderBoxRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanBusy, setScanBusy] = useState(false);
  const [scanResult, setScanResult] = useState<BoxScanResult | null>(null);
  const [acting, setActing] = useState(false);
  const [itemsOpen, setItemsOpen] = useState(false);
  const [boxesOpen, setBoxesOpen] = useState(false);
  const boxesReady = useRef(false);

  const refreshBoxes = useCallback(async () => {
    if (!orderId) return;
    const rows = await getOrderBoxes(orderId, false);
    setOrderBoxes(rows);
  }, [orderId]);

  const loadOrder = useCallback(
    async (showLoader: boolean) => {
      if (!orderId) return;
      if (showLoader) setLoading(true);
      try {
        const [data, details] = await Promise.all([
          getDeliveryItems(orderId),
          getOrderPickupDetails(orderId),
          refreshBoxes(),
        ]);
        setItems(data);
        setCustomerName(details.customerName);
        setCustomerPhone(details.customerPhone);
        setSpecialInstructions(details.specialInstructions);
      } finally {
        if (showLoader) setLoading(false);
      }
    },
    [orderId, refreshBoxes],
  );

  useEffect(() => {
    void loadOrder(true);
  }, [loadOrder]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await loadOrder(false);
    } finally {
      setRefreshing(false);
    }
  }, [loadOrder]);

  const activeBoxes = orderBoxes.filter((b) => !b.releasedAt);
  const allReleased = activeBoxes.length === 0;
  const hadBoxes = orderBoxes.length > 0;
  const canComplete = allReleased;

  const total = items.reduce((s, i) => s + i.quantity, 0);
  const itemGroups = useMemo(() => groupDeliveryItems(items), [items]);

  useEffect(() => {
    if (loading || boxesReady.current) return;
    boxesReady.current = true;
    setBoxesOpen(orderBoxes.some((box) => !box.releasedAt));
  }, [loading, orderBoxes]);

  useEffect(() => {
    if (scanResult) setBoxesOpen(true);
  }, [scanResult]);

  const handleScanCode = async (code: string) => {
    if (!orderId) return;
    setScanBusy(true);
    try {
      const result = await resolveBoxScan(code, { orderId, mode: 'delivery' });
      setScanResult(result);
      setScannerOpen(false);
      if (!result.ok || (result.error && !result.canAct)) {
        if (!result.box) {
          Alert.alert('Scan failed', result.error || 'Unknown box code');
        }
      }
    } catch (error) {
      Alert.alert(
        'Scan failed',
        error instanceof Error ? error.message : 'Could not resolve box',
      );
    } finally {
      setScanBusy(false);
    }
  };

  const handleRelease = async () => {
    if (!orderId || !scanResult?.box?.boxCode) return;
    setActing(true);
    try {
      await releaseBoxFromOrder(orderId, scanResult.box.boxCode);
      await refreshBoxes();
      setScanResult(null);
      Alert.alert('Box released', `${scanResult.box.boxCode} is now available.`);
    } catch (error) {
      Alert.alert(
        'Release failed',
        error instanceof Error ? error.message : 'Could not release box',
      );
      // Refresh in case WRONG_BOX_SCAN / state changed
      await refreshBoxes();
    } finally {
      setActing(false);
    }
  };

  const finishDelivery = useCallback(async () => {
    if (!orderId) return;
    setSubmitting(true);
    try {
      await markOrderDelivered(orderId);
      setPaymentOpen(false);
      router.back();
    } finally {
      setSubmitting(false);
    }
  }, [orderId, router]);

  const handleConfirm = async () => {
    if (!orderId) return;
    if (!canComplete) {
      Alert.alert(
        'Release boxes first',
        'Scan and Release every assigned box before completing delivery.',
      );
      return;
    }
    if (AUTH_PROVIDER === 'mock') {
      setSubmitting(true);
      try {
        await confirmDelivery(orderId);
        router.back();
      } catch (error) {
        if (isInsufficientDeliveryWalletError(error)) {
          Alert.alert(
            'Insufficient wallet balance',
            `Ask the customer to add money, then deliver again.\n\nRequired: ₹${error.amount}\nWallet: ₹${error.balance}`,
          );
          return;
        }
        Alert.alert(
          'Delivery failed',
          error instanceof Error ? error.message : 'Could not confirm delivery',
        );
      } finally {
        setSubmitting(false);
      }
      return;
    }
    setPaymentOpen(true);
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.header}>
        <Pressable
          style={styles.back}
          onPress={() => router.back()}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel="Back"
        >
          <MaterialCommunityIcons name="arrow-left" size={24} color={colors.icon.primary} />
        </Pressable>
        <Text style={styles.title}>Deliver — Flat {flat}</Text>
        <View style={styles.back} />
      </View>

      {loading ? (
        <ActivityIndicator style={styles.loader} color={colors.brand.primary} />
      ) : (
        <>
          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.list}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={() => void onRefresh()}
                tintColor={colors.brand.primary}
                colors={[colors.brand.primary]}
              />
            }
          >
            <StopSummary
              name={customerName}
              phone={customerPhone}
              note={specialInstructions}
              orderId={orderId}
              jobType="delivery"
              showNotify
            />
            <View style={styles.card}>
              <Pressable
                style={styles.sectionHead}
                onPress={() => setItemsOpen((open) => !open)}
                disabled={items.length === 0}
                accessibilityRole="button"
                accessibilityState={{ expanded: itemsOpen }}
                accessibilityLabel={itemsOpen ? 'Hide items' : 'Show items'}
              >
                <MaterialCommunityIcons name="hanger" size={18} color={colors.icon.secondary} />
                <Text style={styles.sectionTitle}>Items</Text>
                <Text style={styles.sectionMeta}>{items.length === 0 ? 'None' : total}</Text>
                {items.length > 0 ? (
                  <MaterialCommunityIcons
                    name={itemsOpen ? 'chevron-up' : 'chevron-down'}
                    size={20}
                    color={colors.text.secondary}
                  />
                ) : null}
              </Pressable>
              {itemsOpen && itemGroups.length > 0 ? (
                <View style={styles.sectionBody}>
                  {itemGroups.map((group, groupIndex) => (
                    <View
                      key={group.key}
                      style={groupIndex > 0 ? styles.serviceGroupNext : styles.serviceGroup}
                    >
                      <Text style={styles.serviceTitle}>{group.title}</Text>
                      {group.lines.map((line) => (
                        <Text key={line.key} style={styles.itemLine}>
                          <Text style={styles.itemQty}>{line.quantity}× </Text>
                          <Text style={styles.itemGarment}>{line.garmentName}</Text>
                          {line.subcategory ? (
                            <Text style={styles.itemSub}>.{line.subcategory}</Text>
                          ) : null}
                        </Text>
                      ))}
                    </View>
                  ))}
                </View>
              ) : null}
            </View>

            <View style={styles.card}>
              <Pressable
                style={styles.sectionHead}
                onPress={() => setBoxesOpen((open) => !open)}
                disabled={!hadBoxes}
                accessibilityRole="button"
                accessibilityState={{ expanded: boxesOpen }}
                accessibilityLabel={boxesOpen ? 'Hide boxes' : 'Show boxes'}
              >
                <MaterialCommunityIcons
                  name="package-variant-closed"
                  size={18}
                  color={colors.icon.secondary}
                />
                <Text style={styles.sectionTitle}>Boxes</Text>
                <Text
                  style={[
                    styles.sectionMeta,
                    hadBoxes && allReleased && styles.metaOk,
                    hadBoxes && !allReleased && styles.metaWarn,
                  ]}
                >
                  {hadBoxes ? (allReleased ? 'Done' : `${activeBoxes.length} left`) : 'None'}
                </Text>
                {hadBoxes ? (
                  <MaterialCommunityIcons
                    name={boxesOpen ? 'chevron-up' : 'chevron-down'}
                    size={20}
                    color={colors.text.secondary}
                  />
                ) : null}
              </Pressable>
              {boxesOpen && hadBoxes ? (
                <View style={styles.sectionBody}>
                  {orderBoxes.map((box) => {
                    const released = Boolean(box.releasedAt);
                    return (
                      <View key={box.id} style={styles.boxRow}>
                        <MaterialCommunityIcons
                          name={released ? 'check-circle' : 'package-variant-closed'}
                          size={16}
                          color={
                            released ? colors.status.success.foreground : colors.icon.secondary
                          }
                        />
                        <Text style={styles.boxCode} numberOfLines={1}>
                          {box.boxCode}
                        </Text>
                        <Text style={released ? styles.boxDone : styles.boxOpen}>
                          {released ? 'Done' : 'Open'}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              ) : null}
              {scanResult ? (
                <View style={styles.scanResultWrap}>
                  <BoxDetailsCard
                    result={scanResult}
                    mode="delivery"
                    compact
                    acting={acting}
                    onRelease={() => void handleRelease()}
                    onDismiss={() => setScanResult(null)}
                  />
                </View>
              ) : null}
            </View>
          </ScrollView>

          <View style={styles.footer}>
            <View style={styles.footerRow}>
              {hadBoxes && !allReleased ? (
                <Pressable style={styles.scanBtn} onPress={() => setScannerOpen(true)}>
                  <MaterialCommunityIcons
                    name="qrcode-scan"
                    size={18}
                    color={colors.brand.onPrimary}
                  />
                  <Text style={styles.confirmText}>Scan</Text>
                </Pressable>
              ) : null}
              <Pressable
                style={[
                  styles.confirmBtn,
                  (!canComplete || submitting) && styles.confirmDisabled,
                ]}
                onPress={handleConfirm}
                disabled={!canComplete || submitting}
              >
                {submitting ? (
                  <ActivityIndicator color={colors.brand.onPrimary} />
                ) : (
                  <Text style={styles.confirmText}>Delivered</Text>
                )}
              </Pressable>
            </View>
            {orderId ? (
              <FailStopButton
                orderId={orderId}
                jobType="delivery"
                onFailed={() => router.back()}
              />
            ) : null}
          </View>
        </>
      )}

      <BoxQrScanner
        visible={scannerOpen}
        title="Scan box to release"
        busy={scanBusy}
        onClose={() => setScannerOpen(false)}
        onScan={(code) => void handleScanCode(code)}
      />
      {orderId ? (
        <DeliveryPaymentSheet
          visible={paymentOpen}
          orderId={orderId}
          onClose={() => setPaymentOpen(false)}
          onPaid={finishDelivery}
        />
      ) : null}
    </SafeAreaView>
  );
}

const { fontFamily } = typographyScale;
const fonts = fontFamily.native;

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.surface.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border.divider,
    zIndex: 2,
  },
  back: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  title: {
    flex: 1,
    textAlign: 'center',
    fontFamily: fonts.poppins.semibold,
    fontSize: 16,
    color: colors.text.heading,
  },
  loader: { marginTop: spacing['2xl'] },
  scroll: { flex: 1 },
  list: { padding: spacing.lg, paddingBottom: spacing.md, gap: spacing.sm },
  card: {
    backgroundColor: colors.surface.elevated,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border.default,
    overflow: 'hidden',
  },
  sectionHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 48,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  sectionTitle: {
    flex: 1,
    fontFamily: fonts.inter.semibold,
    fontSize: 15,
    color: colors.text.heading,
  },
  sectionMeta: {
    fontFamily: fonts.inter.semibold,
    fontSize: 13,
    color: colors.text.secondary,
  },
  metaOk: { color: colors.status.success.foreground },
  metaWarn: { color: colors.status.warning.foreground },
  sectionBody: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.border.divider,
    paddingTop: spacing.sm,
  },
  serviceGroup: { gap: 2 },
  serviceGroupNext: { gap: 2, marginTop: spacing.md },
  serviceTitle: {
    fontFamily: fonts.poppins.semibold,
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.4,
    color: colors.text.secondary,
    marginBottom: 2,
  },
  itemLine: {
    fontFamily: fonts.inter.regular,
    fontSize: 13,
    lineHeight: 18,
    color: colors.text.primary,
  },
  itemQty: { fontFamily: fonts.inter.semibold, fontSize: 13, color: colors.text.heading },
  itemGarment: { fontFamily: fonts.inter.medium, fontSize: 13, color: colors.text.primary },
  itemSub: { fontFamily: fonts.inter.regular, fontSize: 12, color: colors.text.muted },
  boxRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 28 },
  boxCode: {
    flex: 1,
    fontFamily: fonts.inter.semibold,
    fontSize: 14,
    color: colors.text.heading,
  },
  boxDone: { fontFamily: fonts.inter.semibold, fontSize: 12, color: colors.status.success.foreground },
  boxOpen: { fontFamily: fonts.inter.semibold, fontSize: 12, color: colors.status.warning.foreground },
  scanResultWrap: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.xs,
    paddingBottom: spacing.md,
  },
  footer: {
    padding: spacing.lg,
    backgroundColor: colors.surface.background,
    borderTopWidth: 1,
    borderTopColor: colors.border.divider,
    gap: spacing.sm,
  },
  footerRow: { flexDirection: 'row', gap: spacing.sm },
  scanBtn: {
    flex: 1,
    backgroundColor: colors.brand.primary,
    borderRadius: radius.lg,
    paddingVertical: spacing.md,
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'center',
    gap: spacing.sm,
  },
  confirmBtn: {
    flex: 1,
    backgroundColor: colors.status.success.foreground,
    borderRadius: radius.lg,
    paddingVertical: spacing.md,
    alignItems: 'center',
  },
  confirmDisabled: { opacity: 0.6 },
  confirmText: { fontFamily: fonts.poppins.semibold, fontSize: 16, color: colors.brand.onPrimary },
});
