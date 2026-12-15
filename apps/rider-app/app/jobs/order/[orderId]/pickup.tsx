import { MaterialCommunityIcons } from '@expo/vector-icons';
import {
  clampServiceQuantity,
  filterCatalogItems,
  formatExtraDetailsSummary,
  formatReadyIn,
  isWeightService,
  maxQuantityForService,
  pieceUnitPrice,
  resolveCatalogBrowse,
  type BoxScanResult,
  type GarmentExtraDetails,
  type OrderBoxRow,
  type ServiceLineId,
} from '@ironcloud/db';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { colors, radius, spacing, typographyScale } from '@ironcloud/ui';

import { GarmentCatalogFilters } from '../../../../src/features/jobs/components/GarmentCatalogFilters';
import { ExtraDetailsModal } from '../../../../src/features/jobs/components/ExtraDetailsModal';
import { BoxDetailsCard } from '../../../../src/features/jobs/components/BoxDetailsCard';
import { BoxQrScanner } from '../../../../src/features/jobs/components/BoxQrScanner';
import { StopSummary } from '../../../../src/features/jobs/components/StopSummary';
import { formatPickupShareText } from '../../../../src/features/jobs/shareCollectedGarments';
import { PickupPhotosSection } from '../../../../src/features/jobs/components/PickupPhotosSection';
import {
  attachBoxToOrder,
  getOrderBoxes,
  resolveBoxScan,
} from '../../../../src/features/jobs/services/box.service';
import {
  cancelCollectedOrder,
  confirmPickup,
  fetchGarmentCategoryOrder,
  getGarmentCatalog,
  getOrderEstimatePrefill,
  getOrderItemsPrefill,
  getOrderPickupDetails,
  getOrderPricingContext,
  isInsufficientWalletError,
  updatePickupItems,
  type GarmentCatalogItem,
} from '../../../../src/features/jobs/services/pickup.service';

type Step = 'boxes' | 'garments' | 'review';

export default function PickupScreen() {
  const router = useRouter();
  const { orderId, communityId, flat, mode, tower, day } = useLocalSearchParams<{
    orderId: string;
    communityId: string;
    flat?: string;
    mode?: string;
    tower?: string;
    day?: string;
  }>();
  const isEditMode = mode === 'edit';

  const [step, setStep] = useState<Step>(isEditMode ? 'garments' : 'boxes');
  const [catalog, setCatalog] = useState<GarmentCatalogItem[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [pieces, setPieces] = useState<Record<string, GarmentExtraDetails[]>>({});
  const [detailPrompt, setDetailPrompt] = useState<{
    serviceId: string;
    index: number | null;
  } | null>(null);
  const [fromCustomerEstimate, setFromCustomerEstimate] = useState(false);
  const [fromConfirmedItems, setFromConfirmedItems] = useState(false);
  const [estimatedAmount, setEstimatedAmount] = useState<number | null>(null);
  const [orderNumber, setOrderNumber] = useState('');
  const [specialInstructions, setSpecialInstructions] = useState<string | null>(null);
  const [customerName, setCustomerName] = useState<string | null>(null);
  const [customerPhone, setCustomerPhone] = useState<string | null>(null);
  const [orderTower, setOrderTower] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [photoRefreshKey, setPhotoRefreshKey] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [deliverTomorrow, setDeliverTomorrow] = useState(true);

  const [attachedBoxes, setAttachedBoxes] = useState<OrderBoxRow[]>([]);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanBusy, setScanBusy] = useState(false);
  const [scanResult, setScanResult] = useState<BoxScanResult | null>(null);
  const [acting, setActing] = useState(false);
  const [garmentQuery, setGarmentQuery] = useState('');
  const [serviceLine, setServiceLine] = useState('');
  const [garmentCategory, setGarmentCategory] = useState('');
  const [categoryOrder, setCategoryOrder] = useState<string[]>([]);
  const [boxesOpen, setBoxesOpen] = useState(false);
  const boxesReady = useRef(false);

  const refreshBoxes = useCallback(async () => {
    if (!orderId) return;
    const rows = await getOrderBoxes(orderId, true);
    setAttachedBoxes(rows);
  }, [orderId]);

  const loadOrder = useCallback(
    async (showLoader: boolean) => {
      if (!communityId || !orderId) return;
      if (showLoader) setLoading(true);
      try {
        const pricingCtx = await getOrderPricingContext(orderId);
        const [items, categoryNames, estimatePrefill, itemsPrefill, details] = await Promise.all([
          getGarmentCatalog({
            communityId: pricingCtx.communityId || communityId,
            userId: pricingCtx.customerId,
            city: pricingCtx.city,
          }),
          fetchGarmentCategoryOrder(),
          getOrderEstimatePrefill(orderId),
          getOrderItemsPrefill(orderId),
          getOrderPickupDetails(orderId),
          refreshBoxes(),
        ]);

        const preferConfirmed = isEditMode || itemsPrefill.hasItems;
        const sourceCounts = preferConfirmed
          ? itemsPrefill.counts
          : estimatePrefill.counts;

        const nextPieces: Record<string, GarmentExtraDetails[]> = {};
        const nextCounts: Record<string, number> = {};
        for (const item of items) {
          if (item.extraDetailsEnabled) {
            nextPieces[item.serviceId] = preferConfirmed
              ? itemsPrefill.pieces[item.serviceId] ?? []
              : [];
            nextCounts[item.serviceId] = preferConfirmed
              ? itemsPrefill.counts[item.serviceId] || 0
              : 0;
          } else {
            nextPieces[item.serviceId] = [];
            nextCounts[item.serviceId] = sourceCounts[item.serviceId] || 0;
          }
        }

        setCatalog(items);
        setCategoryOrder(categoryNames);
        setPieces(nextPieces);
        setCounts(nextCounts);
        setFromConfirmedItems(preferConfirmed && itemsPrefill.hasItems);
        setFromCustomerEstimate(!preferConfirmed && estimatePrefill.hasEstimate);
        setEstimatedAmount(estimatePrefill.estimatedAmount ?? details.estimatedAmount);
        setOrderNumber(details.orderNumber);
        setSpecialInstructions(details.specialInstructions);
        setCustomerName(details.customerName);
        setCustomerPhone(details.customerPhone);
        setOrderTower(details.tower);
      } finally {
        if (showLoader) setLoading(false);
      }
    },
    [communityId, orderId, isEditMode, refreshBoxes],
  );

  useEffect(() => {
    void loadOrder(true);
  }, [loadOrder]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await loadOrder(false);
      setPhotoRefreshKey((key) => key + 1);
    } finally {
      setRefreshing(false);
    }
  }, [loadOrder]);

  useEffect(() => {
    if (loading || boxesReady.current) return;
    boxesReady.current = true;
    setBoxesOpen(attachedBoxes.length > 0);
  }, [loading, attachedBoxes]);

  useEffect(() => {
    if (scanResult) setBoxesOpen(true);
  }, [scanResult]);

  const routeParam = (value: string | string[] | undefined): string => {
    if (Array.isArray(value)) return value[0] ?? '';
    return value ?? '';
  };

  const returnToOrderList = () => {
    const community = routeParam(communityId);
    const towerName = routeParam(tower) || orderTower || '';
    const dayValue = routeParam(day) || '0';
    if (community && towerName) {
      router.replace({
        pathname: '/jobs/community/[communityId]/[tower]',
        params: {
          communityId: community,
          tower: towerName,
          day: dayValue,
        },
      });
      return;
    }
    if (community) {
      router.replace({
        pathname: '/jobs/community/[communityId]',
        params: { communityId: community, day: dayValue },
      });
      return;
    }
    router.replace('/(tabs)/home');
  };

  const browse = useMemo(
    () =>
      resolveCatalogBrowse(
        catalog,
        { serviceLine, garmentCategory },
        { savedOrder: categoryOrder },
      ),
    [catalog, categoryOrder, garmentCategory, serviceLine],
  );

  useEffect(() => {
    if (browse.serviceLine && browse.serviceLine !== serviceLine) {
      setServiceLine(browse.serviceLine);
    }
    if (browse.garmentCategory && browse.garmentCategory !== garmentCategory) {
      setGarmentCategory(browse.garmentCategory);
    }
  }, [browse.garmentCategory, browse.serviceLine, garmentCategory, serviceLine]);

  const visibleGarments = useMemo(() => {
    if (!browse.serviceLine || !browse.garmentCategory) return [];
    return filterCatalogItems(catalog, {
      serviceLine: browse.serviceLine,
      garmentCategory: browse.garmentCategory,
      query: garmentQuery,
    });
  }, [browse.garmentCategory, browse.serviceLine, catalog, garmentQuery]);

  const quantityFor = (item: GarmentCatalogItem) => {
    const plain = counts[item.serviceId] || 0;
    if (!item.extraDetailsEnabled) return plain;
    return plain + (pieces[item.serviceId]?.length ?? 0);
  };

  const lineTotalFor = (item: GarmentCatalogItem) => {
    const plain = (counts[item.serviceId] || 0) * item.unitPrice;
    if (!item.extraDetailsEnabled) return plain;
    return (
      plain +
      (pieces[item.serviceId] ?? []).reduce(
        (sum, piece) => sum + pieceUnitPrice(item.unitPrice, piece),
        0,
      )
    );
  };

  const total = catalog.reduce((sum, item) => sum + quantityFor(item), 0);
  const runningTotal = catalog.reduce((sum, item) => sum + lineTotalFor(item), 0);
  const selectedLines = useMemo(
    () =>
      catalog
        .map((item) => {
          const plainQuantity = counts[item.serviceId] || 0;
          const itemPieces = item.extraDetailsEnabled ? pieces[item.serviceId] ?? [] : [];
          const quantity = plainQuantity + itemPieces.length;
          const lineTotal =
            plainQuantity * item.unitPrice +
            itemPieces.reduce((sum, piece) => sum + pieceUnitPrice(item.unitPrice, piece), 0);
          return { item, quantity, lineTotal, pieces: itemPieces, plainQuantity };
        })
        .filter((line) => line.quantity > 0),
    [catalog, counts, pieces],
  );

  const adjust = (serviceId: string, delta: number) => {
    const item = catalog.find((entry) => entry.serviceId === serviceId);
    if (!item) return;
    if (item.extraDetailsEnabled && delta > 0) {
      if (quantityFor(item) >= maxQuantityForService(item)) return;
      setDetailPrompt({ serviceId, index: null });
      return;
    }
    if (item.extraDetailsEnabled && delta < 0 && (pieces[serviceId]?.length ?? 0) > 0) {
      setPieces((prev) => ({
        ...prev,
        [serviceId]: (prev[serviceId] ?? []).slice(0, -1),
      }));
      return;
    }
    setCounts((prev) => ({
      ...prev,
      [serviceId]: clampServiceQuantity((prev[serviceId] || 0) + delta, item),
    }));
  };

  const savePiece = (details: GarmentExtraDetails) => {
    if (!detailPrompt) return;
    const { serviceId, index } = detailPrompt;
    setPieces((prev) => {
      const list = [...(prev[serviceId] ?? [])];
      if (index == null) list.push(details);
      else list[index] = details;
      return { ...prev, [serviceId]: list };
    });
    setDetailPrompt(null);
  };

  const handleScanCode = async (code: string) => {
    if (!orderId) return;
    setScanBusy(true);
    try {
      const result = await resolveBoxScan(code, { orderId, mode: 'pickup' });
      setScanResult(result);
      setScannerOpen(false);
      if (!result.ok || result.error) {
        // Still show details card when possible; alert for hard failures with no box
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

  const handleAttach = async () => {
    if (!orderId || !scanResult?.box?.boxCode) return;
    setActing(true);
    try {
      await attachBoxToOrder(orderId, scanResult.box.boxCode);
      await refreshBoxes();
      setScanResult(null);
      Alert.alert('Box attached', `${scanResult.box.boxCode} linked to this order.`);
    } catch (error) {
      Alert.alert(
        'Attach failed',
        error instanceof Error ? error.message : 'Could not attach box',
      );
    } finally {
      setActing(false);
    }
  };

  const handleConfirm = async () => {
    if (!orderId || !communityId || total === 0) return;
    if (!isEditMode && attachedBoxes.length === 0) {
      Alert.alert('Boxes required', 'Attach at least one box before confirming pickup.');
      setStep('boxes');
      return;
    }
    setSubmitting(true);
    try {
      const lines = catalog.flatMap((item) => {
        const plain = counts[item.serviceId] || 0;
        const itemPieces = item.extraDetailsEnabled ? pieces[item.serviceId] ?? [] : [];
        const next: {
          serviceId: string;
          quantity: number;
          extraDetails?: GarmentExtraDetails;
        }[] = [];
        if (plain > 0) next.push({ serviceId: item.serviceId, quantity: plain });
        for (const piece of itemPieces) {
          next.push({ serviceId: item.serviceId, quantity: 1, extraDetails: piece });
        }
        return next;
      });

      if (isEditMode) {
        await updatePickupItems(orderId, communityId, lines);
      } else {
        await confirmPickup(orderId, communityId, lines, { deliverTomorrow });
      }
      returnToOrderList();
    } catch (error) {
      if (isInsufficientWalletError(error)) {
        const amount =
          'amount' in error && typeof error.amount === 'number'
            ? error.amount
            : runningTotal;
        const balance =
          'balance' in error && typeof error.balance === 'number'
            ? error.balance
            : 0;
        Alert.alert(
          'Insufficient wallet balance',
          `This order was already charged. Ask the customer to add money so the amount can be updated.\n\nRequired: ₹${amount}\nWallet: ₹${balance}`,
        );
        return;
      }
      Alert.alert(
        isEditMode ? 'Update failed' : 'Pickup failed',
        error instanceof Error ? error.message : 'Could not save items',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelOrder = async () => {
    if (!orderId || submitting) return;
    const message =
      'The full collected amount goes back to the customer wallet.';
    const confirmed =
      Platform.OS === 'web'
        ? typeof window === 'undefined' || window.confirm(`Cancel this order? ${message}`)
        : await new Promise<boolean>((resolve) => {
            Alert.alert(
              'Cancel this order?',
              message,
              [
                { text: 'Keep order', style: 'cancel', onPress: () => resolve(false) },
                { text: 'Cancel order', style: 'destructive', onPress: () => resolve(true) },
              ],
              { cancelable: true, onDismiss: () => resolve(false) },
            );
          });
    if (!confirmed) return;

    setSubmitting(true);
    try {
      await cancelCollectedOrder(orderId);
      returnToOrderList();
    } catch (error) {
      Alert.alert(
        'Cancel failed',
        error instanceof Error ? error.message : 'Could not cancel this order',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const stopSummary = (
    <StopSummary
      name={customerName}
      phone={customerPhone}
      note={specialInstructions}
      orderId={orderId}
      jobType="pickup"
      showNotify={!isEditMode}
    />
  );

  const screenTitle = isEditMode
    ? step === 'review'
      ? `Review — Flat ${flat}`
      : `Edit — Flat ${flat}`
    : step === 'review'
      ? `Review — Flat ${flat}`
      : `Collect — Flat ${flat}`;

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.header}>
        <Pressable
          style={styles.back}
          onPress={() => {
            if (step === 'review') {
              setStep('garments');
              return;
            }
            if (step === 'garments' && !isEditMode) {
              setStep('boxes');
              return;
            }
            returnToOrderList();
          }}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel="Back"
        >
          <MaterialCommunityIcons name="arrow-left" size={24} color={colors.icon.primary} />
        </Pressable>
        <Text style={styles.title}>{screenTitle}</Text>
        <View style={styles.back} />
      </View>

      {loading ? (
        <ActivityIndicator style={styles.loader} color={colors.brand.primary} />
      ) : step === 'boxes' && !isEditMode ? (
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
            {stopSummary}
            <View style={styles.card}>
              <Pressable
                style={styles.sectionHead}
                onPress={() => setBoxesOpen((open) => !open)}
                disabled={attachedBoxes.length === 0}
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
                <Text style={styles.sectionMeta}>
                  {attachedBoxes.length === 0 ? 'None' : attachedBoxes.length}
                </Text>
                {attachedBoxes.length > 0 ? (
                  <MaterialCommunityIcons
                    name={boxesOpen ? 'chevron-up' : 'chevron-down'}
                    size={20}
                    color={colors.text.secondary}
                  />
                ) : null}
              </Pressable>
              {boxesOpen && attachedBoxes.length > 0 ? (
                <View style={styles.sectionBody}>
                  {attachedBoxes.map((box) => (
                    <View key={box.id} style={styles.boxRow}>
                      <MaterialCommunityIcons
                        name="package-variant-closed"
                        size={16}
                        color={colors.icon.secondary}
                      />
                      <Text style={styles.boxCode} numberOfLines={1}>
                        {box.boxCode}
                      </Text>
                      <Text style={styles.boxAttached}>Attached</Text>
                    </View>
                  ))}
                </View>
              ) : null}
              {scanResult ? (
                <View style={styles.scanResultWrap}>
                  <BoxDetailsCard
                    result={scanResult}
                    mode="pickup"
                    compact
                    acting={acting}
                    onAttach={() => void handleAttach()}
                    onDismiss={() => setScanResult(null)}
                  />
                </View>
              ) : null}
            </View>
          </ScrollView>

          <View style={styles.footer}>
            <View style={styles.footerRow}>
              <Pressable style={styles.scanBtn} onPress={() => setScannerOpen(true)}>
                <MaterialCommunityIcons
                  name="qrcode-scan"
                  size={18}
                  color={colors.brand.onPrimary}
                />
                <Text style={styles.confirmText}>Scan</Text>
              </Pressable>
              <Pressable
                style={[
                  styles.confirmBtn,
                  attachedBoxes.length === 0 && styles.confirmDisabled,
                ]}
                disabled={attachedBoxes.length === 0}
                onPress={() => setStep('garments')}
              >
                <Text style={styles.confirmText}>Items</Text>
              </Pressable>
            </View>
          </View>
        </>
      ) : step === 'review' ? (
        <>
          <ScrollView style={styles.scroll} contentContainerStyle={styles.list}>
            {stopSummary}
            <View style={styles.card}>
              <View style={styles.sectionHead}>
                <MaterialCommunityIcons name="hanger" size={18} color={colors.icon.secondary} />
                <Text style={styles.sectionTitle}>Items</Text>
                <Text style={styles.sectionMeta}>{total}</Text>
                <Pressable
                  style={styles.shareBtn}
                  onPress={() => {
                    const message = formatPickupShareText({
                      orderNumber,
                      flat: typeof flat === 'string' ? flat : '',
                      customerName,
                      lines: selectedLines.map((line) => ({
                        name: line.item.name,
                        quantity: line.quantity,
                        serviceLine: line.item.serviceLine,
                        garmentCategory: line.item.garmentCategory,
                      })),
                    });
                    void Share.share({ message }).catch(() => {
                      // The sheet was dismissed, or this device has no share target.
                    });
                  }}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel="Share collected garments"
                >
                  <MaterialCommunityIcons
                    name="share-variant-outline"
                    size={18}
                    color={colors.brand.primary}
                  />
                </Pressable>
              </View>
              <View style={styles.sectionBody}>
            {selectedLines.map((line) => {
              const unitSuffix = isWeightService(line.item) ? '/ kg' : 'each';
              return (
                <View key={line.item.serviceId} style={styles.reviewLine}>
                  <View style={styles.rowLeft}>
                    <MaterialCommunityIcons
                      name="hanger"
                      size={20}
                      color={colors.icon.secondary}
                    />
                    <View style={styles.rowText}>
                      <Text style={styles.rowName}>{line.item.name}</Text>
                      {line.pieces.length > 0 ? (
                        <>
                          {line.plainQuantity > 0 ? (
                            <Text style={styles.rowPrice}>
                              ₹{line.item.unitPrice} {unitSuffix} · × {line.plainQuantity}
                            </Text>
                          ) : null}
                          {line.pieces.map((piece, index) => (
                            <Text key={`${line.item.serviceId}-${index}`} style={styles.rowReady}>
                              {formatExtraDetailsSummary(piece)} · ₹
                              {pieceUnitPrice(line.item.unitPrice, piece)}
                            </Text>
                          ))}
                        </>
                      ) : (
                        <Text style={styles.rowPrice}>
                          ₹{line.item.unitPrice} {unitSuffix} · × {line.quantity}
                        </Text>
                      )}
                      {line.item.estimatedDays != null && line.item.estimatedDays > 0 ? (
                        <View style={styles.readyRow}>
                          <MaterialCommunityIcons
                            name="clock-outline"
                            size={12}
                            color={colors.text.muted}
                          />
                          <Text style={styles.rowReady}>
                            {formatReadyIn(line.item.estimatedDays)}
                          </Text>
                        </View>
                      ) : null}
                    </View>
                  </View>
                  <Text style={styles.rowLineTotal}>₹{line.lineTotal}</Text>
                </View>
              );
            })}
              </View>
            </View>
          </ScrollView>

          <View style={styles.footer}>
            <Text style={styles.totalLabel}>
              Total items: {total}
              {total > 0 ? `  ·  ₹${runningTotal}` : ''}
            </Text>
            {!isEditMode ? (
              <Pressable
                style={styles.tomorrowRow}
                onPress={() => setDeliverTomorrow((checked) => !checked)}
                disabled={submitting}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: deliverTomorrow }}
                accessibilityLabel="Tomorrow delivery"
              >
                <MaterialCommunityIcons
                  name={deliverTomorrow ? 'checkbox-marked' : 'checkbox-blank-outline'}
                  size={22}
                  color={colors.brand.primary}
                />
                <Text style={styles.tomorrowLabel}>Tomorrow delivery</Text>
              </Pressable>
            ) : null}
            <Pressable
              style={[styles.confirmBtn, (total === 0 || submitting) && styles.confirmDisabled]}
              onPress={handleConfirm}
              disabled={total === 0 || submitting}
            >
              {submitting ? (
                <ActivityIndicator color={colors.brand.onPrimary} />
              ) : (
                <Text style={styles.confirmText}>
                  {isEditMode ? 'Save item changes' : 'Confirm and Pick Up'}
                </Text>
              )}
            </Pressable>
            {isEditMode ? (
              <Pressable
                style={[styles.cancelBtn, submitting && styles.confirmDisabled]}
                onPress={() => void handleCancelOrder()}
                disabled={submitting}
                accessibilityRole="button"
                accessibilityLabel="Cancel order"
              >
                <Text style={styles.cancelText}>Cancel order</Text>
              </Pressable>
            ) : null}
          </View>
        </>
      ) : (
        <>
          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.list}
            keyboardShouldPersistTaps="handled"
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={() => void onRefresh()}
                tintColor={colors.brand.primary}
                colors={[colors.brand.primary]}
              />
            }
          >
            {stopSummary}
            {!isEditMode && attachedBoxes.length > 0 ? (
              <Text style={styles.note}>
                Boxes: {attachedBoxes.map((box) => box.boxCode).join(', ')}
              </Text>
            ) : null}

            {fromConfirmedItems ? (
              <Text style={styles.note}>Collected items. Adjust counts, then save.</Text>
            ) : null}

            {fromCustomerEstimate && !fromConfirmedItems ? (
              <Text style={styles.note}>
                From the customer estimate
                {estimatedAmount != null ? ` · ₹${estimatedAmount}` : ''}. Adjust if needed.
                {catalog.some((item) => item.extraDetailsEnabled)
                  ? ' Tap plus for items that need extra details.'
                  : ''}
              </Text>
            ) : null}

            {catalog.length === 0 ? (
              <Text style={styles.emptyCatalog}>
                No services available. Check pricing / services setup.
              </Text>
            ) : (
              <>
                <GarmentCatalogFilters
                  serviceLines={browse.serviceLines}
                  serviceLine={browse.serviceLine ?? ''}
                  onServiceLineChange={(id: ServiceLineId) => setServiceLine(id)}
                  query={garmentQuery}
                  onQueryChange={setGarmentQuery}
                  categories={browse.categories}
                  category={browse.garmentCategory ?? ''}
                  onCategoryChange={setGarmentCategory}
                />
                {visibleGarments.length === 0 ? (
                  <Text style={styles.emptyCatalog}>No garments match.</Text>
                ) : null}
                {visibleGarments.map((item) => {
                const count = quantityFor(item);
                const itemPieces = item.extraDetailsEnabled ? pieces[item.serviceId] ?? [] : [];
                const atMin = count <= 0;
                const atMax = count >= maxQuantityForService(item);
                const unitSuffix = isWeightService(item) ? '/ kg' : 'each';

                return (
                  <View
                    key={item.serviceId}
                    style={[styles.row, styles.rowColumn, count > 0 && styles.rowSelected]}
                  >
                    <View style={styles.rowInner}>
                      <View style={styles.rowLeft}>
                        <MaterialCommunityIcons name="hanger" size={20} color={colors.icon.secondary} />
                        <View style={styles.rowText}>
                          <Text style={styles.rowName}>{item.name}</Text>
                          <Text style={styles.rowPrice}>
                            ₹{item.unitPrice} {unitSuffix}
                            {item.extraDetailsEnabled ? ' · extra details' : ''}
                          </Text>
                          {item.estimatedDays != null && item.estimatedDays > 0 ? (
                            <View style={styles.readyRow}>
                              <MaterialCommunityIcons
                                name="clock-outline"
                                size={12}
                                color={colors.text.muted}
                              />
                              <Text style={styles.rowReady}>{formatReadyIn(item.estimatedDays)}</Text>
                            </View>
                          ) : null}
                        </View>
                      </View>
                      <View style={styles.counter}>
                        <Pressable
                          style={styles.counterBtn}
                          onPress={() => adjust(item.serviceId, -1)}
                          disabled={atMin}
                        >
                          <MaterialCommunityIcons
                            name="minus"
                            size={18}
                            color={atMin ? colors.icon.inactive : colors.brand.primary}
                          />
                        </Pressable>
                        <Text style={styles.counterValue}>{count}</Text>
                        <Pressable
                          style={styles.counterBtn}
                          onPress={() => adjust(item.serviceId, 1)}
                          disabled={atMax}
                        >
                          <MaterialCommunityIcons
                            name="plus"
                            size={18}
                            color={atMax ? colors.icon.inactive : colors.brand.primary}
                          />
                        </Pressable>
                      </View>
                    </View>
                    {itemPieces.length > 0 ? (
                      <View style={styles.pieceList}>
                        {itemPieces.map((piece, index) => (
                          <Pressable
                            key={`${item.serviceId}-${index}`}
                            style={styles.pieceChip}
                            onPress={() => setDetailPrompt({ serviceId: item.serviceId, index })}
                            accessibilityRole="button"
                            accessibilityLabel={`Edit extra details ${index + 1}`}
                          >
                            <Text style={styles.pieceChipText}>
                              {index + 1}. {formatExtraDetailsSummary(piece)} · ₹
                              {pieceUnitPrice(item.unitPrice, piece)}
                            </Text>
                          </Pressable>
                        ))}
                      </View>
                    ) : null}
                  </View>
                );
              })}
              </>
            )}

            {orderId ? (
              <PickupPhotosSection orderId={orderId} refreshKey={photoRefreshKey} />
            ) : null}
          </ScrollView>

          <View style={styles.footer}>
            <Text style={styles.totalLabel}>
              Total items: {total}
              {total > 0 ? `  ·  ₹${runningTotal}` : ''}
            </Text>
            <Pressable
              style={[styles.confirmBtn, total === 0 && styles.confirmDisabled]}
              onPress={() => setStep('review')}
              disabled={total === 0}
            >
              <Text style={styles.confirmText}>Next</Text>
            </Pressable>
          </View>
        </>
      )}

      <ExtraDetailsModal
        visible={detailPrompt != null}
        garmentName={
          catalog.find((item) => item.serviceId === detailPrompt?.serviceId)?.name ?? 'Garment'
        }
        initial={
          detailPrompt?.index != null
            ? pieces[detailPrompt.serviceId]?.[detailPrompt.index] ?? null
            : null
        }
        onSave={savePiece}
        onClose={() => setDetailPrompt(null)}
      />

      <BoxQrScanner
        visible={scannerOpen}
        title="Scan box to attach"
        busy={scanBusy}
        onClose={() => setScannerOpen(false)}
        onScan={(code) => void handleScanCode(code)}
      />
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
  note: {
    fontFamily: fonts.inter.regular,
    fontSize: 13,
    lineHeight: 18,
    color: colors.text.secondary,
  },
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
  sectionBody: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.border.divider,
    paddingTop: spacing.sm,
    gap: spacing.sm,
  },
  boxRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 28 },
  boxCode: {
    flex: 1,
    fontFamily: fonts.inter.semibold,
    fontSize: 14,
    color: colors.text.heading,
  },
  boxAttached: {
    fontFamily: fonts.inter.semibold,
    fontSize: 12,
    color: colors.status.success.foreground,
  },
  reviewLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  shareBtn: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scanResultWrap: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.xs,
    paddingBottom: spacing.md,
  },
  emptyCatalog: {
    fontFamily: fonts.inter.regular,
    fontSize: 13,
    color: colors.text.muted,
    marginTop: spacing.sm,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.surface.elevated,
    borderRadius: radius.lg,
    padding: spacing.md,
    marginBottom: spacing.sm,
    borderWidth: 1,
    borderColor: colors.border.default,
  },
  rowColumn: {
    flexDirection: 'column',
    alignItems: 'stretch',
  },
  rowInner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  pieceList: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    marginTop: spacing.sm,
  },
  pieceChip: {
    maxWidth: '100%',
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border.default,
    backgroundColor: colors.surface.background,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  pieceChipText: {
    fontFamily: fonts.inter.regular,
    fontSize: 12,
    color: colors.text.secondary,
  },
  rowSelected: {
    backgroundColor: colors.brand.accentMuted,
    borderColor: colors.brand.accentSoft,
  },
  rowLineTotal: {
    fontFamily: fonts.inter.semibold,
    fontSize: 14,
    color: colors.text.heading,
    marginLeft: spacing.sm,
  },
  rowLeft: { flexDirection: 'row', alignItems: 'center', flex: 1, gap: spacing.sm },
  rowText: { flex: 1 },
  rowName: { fontFamily: fonts.inter.semibold, fontSize: 14, color: colors.text.heading },
  rowPrice: { fontFamily: fonts.inter.regular, fontSize: 12, color: colors.text.muted },
  readyRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  rowReady: { fontFamily: fonts.inter.medium, fontSize: 12, color: colors.text.secondary },
  counter: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  counterBtn: {
    width: 36,
    height: 36,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border.default,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface.background,
  },
  counterValue: {
    fontFamily: fonts.inter.semibold,
    fontSize: 16,
    color: colors.text.heading,
    minWidth: 24,
    textAlign: 'center',
  },
  footer: {
    padding: spacing.lg,
    backgroundColor: colors.surface.background,
    borderTopWidth: 1,
    borderTopColor: colors.border.divider,
    gap: spacing.sm,
  },
  footerRow: { flexDirection: 'row', gap: spacing.sm },
  totalLabel: {
    fontFamily: fonts.inter.medium,
    fontSize: 13,
    color: colors.text.secondary,
    textAlign: 'center',
  },
  tomorrowRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    minHeight: 44,
  },
  tomorrowLabel: {
    fontFamily: fonts.inter.medium,
    fontSize: 15,
    color: colors.text.heading,
  },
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
    justifyContent: 'center',
  },
  confirmDisabled: { opacity: 0.6 },
  confirmText: { fontFamily: fonts.poppins.semibold, fontSize: 16, color: colors.brand.onPrimary },
  cancelBtn: {
    backgroundColor: colors.surface.elevated,
    borderRadius: radius.lg,
    paddingVertical: spacing.md,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: colors.status.error.foreground,
    minHeight: 48,
    justifyContent: 'center',
  },
  cancelText: {
    fontFamily: fonts.poppins.semibold,
    fontSize: 16,
    color: colors.status.error.foreground,
  },
});
