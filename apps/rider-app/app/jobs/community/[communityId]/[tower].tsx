import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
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

import {
  listServiceLineChoices,
  normalizeGarmentCategory,
  normalizeServiceLine,
  serviceLineLabel,
} from '@ironcloud/db';

import { colors, radius, spacing, typographyScale } from '@ironcloud/ui';

import { FailStopButton } from '../../../../src/features/jobs/components/FailStopButton';
import { NotifyPickupEtaButton } from '../../../../src/features/jobs/components/NotifyPickupEtaButton';
import { resumeFailedPickup } from '../../../../src/features/jobs/services/fail-stop.service';
import { formatPickupShareText } from '../../../../src/features/jobs/shareCollectedGarments';
import {
  getFlatJobs,
  type FlatJob,
  type JobItemSummary,
} from '../../../../src/features/jobs/services/jobs.service';

const PREVIEW_GARMENT_LINES = 4;

type ListLine = {
  key: string;
  quantity: number;
  garmentName: string;
  subcategory: string | null;
};

type ListGroup = {
  key: string;
  title: string | null;
  lines: ListLine[];
};

function groupOrderListItems(items: JobItemSummary[], fromEstimate: boolean): ListGroup[] {
  if (fromEstimate) {
    return [
      {
        key: 'estimate',
        title: null,
        lines: items
          .filter((item) => item.quantity > 0)
          .map((item, index) => ({
            key: `estimate-${item.name}-${index}`,
            quantity: item.quantity,
            garmentName: item.name,
            subcategory: null,
          })),
      },
    ];
  }

  const byService = new Map<
    string,
    Map<string, { garmentName: string; subcategory: string; quantity: number }>
  >();

  for (const item of items) {
    if (item.quantity <= 0) continue;
    const serviceId = normalizeServiceLine(item.serviceLine);
    const garmentName = (item.garmentName || item.name || 'Garment').trim() || 'Garment';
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

function garmentLineCount(groups: ListGroup[]): number {
  return groups.reduce((sum, group) => sum + group.lines.length, 0);
}

function previewGroups(groups: ListGroup[], expanded: boolean): ListGroup[] {
  if (expanded) return groups;
  let remaining = PREVIEW_GARMENT_LINES;
  const visible: ListGroup[] = [];
  for (const group of groups) {
    if (remaining <= 0) break;
    const lines = group.lines.slice(0, remaining);
    remaining -= lines.length;
    if (lines.length === 0) continue;
    visible.push({ ...group, lines });
  }
  return visible;
}

function actionLabel(state: FlatJob['buttonState'], dayOffset: number) {
  if (dayOffset > 0 && (state === 'collect' || state === 'deliver')) {
    return 'Upcoming';
  }
  switch (state) {
    case 'collect':
      return 'Collect';
    case 'deliver':
      return 'Deliver';
    case 'collected':
      return 'View / Edit';
    case 'delivered':
      return 'Delivered';
    case 'failed':
      return 'Failed';
  }
}

function formatRupee(amount: number): string {
  const rounded = Math.round((amount + Number.EPSILON) * 100) / 100;
  return Number.isInteger(rounded) ? `₹${rounded}` : `₹${rounded.toFixed(2)}`;
}

/** Confirmed bill, or the customer estimate while the pickup is still open. */
function orderAmountLabel(flat: FlatJob): string | null {
  if (flat.totalAmount > 0) return formatRupee(flat.totalAmount);
  if (flat.estimatedAmount != null && flat.estimatedAmount > 0) {
    return `Est. ${formatRupee(flat.estimatedAmount)}`;
  }
  return null;
}

function telHref(phone: string | null | undefined): string | null {
  if (!phone?.trim()) return null;
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 10) return null;
  const national = digits.slice(-10);
  return `tel:+91${national}`;
}

export default function FlatListScreen() {
  const router = useRouter();
  const { communityId, tower, day, communityName } = useLocalSearchParams<{
    communityId: string;
    tower: string;
    day?: string;
    communityName?: string;
  }>();
  const dayOffset = Number(day ?? 0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [flats, setFlats] = useState<FlatJob[]>([]);
  const [resumingOrderId, setResumingOrderId] = useState<string | null>(null);
  const [expandedItems, setExpandedItems] = useState<Record<string, boolean>>({});
  const [openDetails, setOpenDetails] = useState<Record<string, boolean>>({});
  const hasLoadedRef = useRef(false);

  const load = useCallback(async (force = false) => {
    if (!communityId || !tower) return;
    if (!hasLoadedRef.current) setLoading(true);
    try {
      const data = await getFlatJobs(
        communityId,
        decodeURIComponent(tower),
        dayOffset,
        'all',
        force ? { force: true } : undefined,
      );
      setFlats(data);
      hasLoadedRef.current = true;
    } finally {
      setLoading(false);
    }
  }, [communityId, tower, dayOffset]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  const openPickup = (flat: FlatJob, editMode: boolean) => {
    router.push({
      pathname: '/jobs/order/[orderId]/pickup',
      params: {
        orderId: flat.orderId,
        communityId: flat.communityId,
        flat: flat.flatNumber,
        tower: typeof tower === 'string' ? tower : flat.tower,
        day: String(dayOffset),
        ...(editMode ? { mode: 'edit' } : {}),
      },
    });
  };

  const handleAction = (flat: FlatJob) => {
    // Future-day jobs are visible for planning but not actionable yet.
    if (dayOffset > 0 && flat.buttonState !== 'collected' && flat.buttonState !== 'delivered') {
      return;
    }
    if (flat.buttonState === 'delivered') return;
    if (flat.buttonState === 'failed') {
      if (flat.jobType !== 'pickup' || dayOffset !== 0 || resumingOrderId) return;
      const resume = () => {
        setResumingOrderId(flat.orderId);
        void resumeFailedPickup(flat.orderId)
          .then(() => openPickup(flat, false))
          .catch((error: unknown) => {
            Alert.alert(
              'Could not collect',
              error instanceof Error ? error.message : 'Try again',
            );
          })
          .finally(() => setResumingOrderId(null));
      };
      const message =
        'The customer may be available now. Make this pickup active so you can collect it?';
      if (Platform.OS === 'web') {
        const confirmed = typeof window === 'undefined' || window.confirm(message);
        if (confirmed) resume();
        return;
      }
      Alert.alert('Make pickup active?', message, [
        { text: 'Not now', style: 'cancel' },
        { text: 'Make active', onPress: resume },
      ]);
      return;
    }

    if (flat.buttonState === 'collect') {
      openPickup(flat, false);
      return;
    }

    if (flat.buttonState === 'collected') {
      openPickup(flat, true);
      return;
    }

    router.push({
      pathname: '/jobs/order/[orderId]/delivery',
      params: {
        orderId: flat.orderId,
        flat: flat.flatNumber,
      },
    });
  };

  const toggleItemList = (jobId: string) => {
    setExpandedItems((current) => ({
      ...current,
      [jobId]: !current[jobId],
    }));
  };

  const toggleDetails = (jobId: string) => {
    setOpenDetails((current) => ({
      ...current,
      [jobId]: !current[jobId],
    }));
  };

  const callCustomer = async (phone: string | null) => {
    const href = telHref(phone);
    if (!href) return;
    try {
      await Linking.openURL(href);
    } catch {
      // Device may not support dialer (e.g. some emulators / web)
    }
  };

  const shareCollectedItems = (flat: FlatJob) => {
    const message = formatPickupShareText({
      orderNumber: flat.orderNumber,
      flat: flat.flatNumber,
      customerName: flat.customerName,
      lines: flat.itemSummary.map((item) => ({
        name: item.garmentName || item.name,
        quantity: item.quantity,
        serviceLine: item.serviceLine ?? '',
        garmentCategory: item.garmentCategory ?? '',
      })),
    });
    void Share.share({ message }).catch(() => {
      // The sheet was dismissed, or this device has no share target.
    });
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.header}>
        <Pressable
          style={styles.back}
          onPress={() => {
            const community = Array.isArray(communityId) ? communityId[0] : communityId;
            const name = Array.isArray(communityName) ? communityName[0] : communityName;
            if (!community) {
              router.replace('/(tabs)/home');
              return;
            }
            router.replace({
              pathname: '/jobs/community/[communityId]',
              params: {
                communityId: community,
                day: String(dayOffset),
                ...(name ? { communityName: name } : {}),
              },
            });
          }}
        >
          <MaterialCommunityIcons name="arrow-left" size={24} color={colors.icon.primary} />
        </Pressable>
        <Text style={styles.title}>Tower {decodeURIComponent(tower || '')}</Text>
        <View style={styles.back} />
      </View>

      {loading ? (
        <ActivityIndicator style={styles.loader} color={colors.brand.primary} />
      ) : (
        <ScrollView
          contentContainerStyle={styles.list}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                void load(true).finally(() => setRefreshing(false));
              }}
              tintColor={colors.brand.primary}
              colors={[colors.brand.primary]}
            />
          }
        >
          {flats.map((flat) => {
            const isDelivered = flat.buttonState === 'delivered';
            const isFailed = flat.buttonState === 'failed';
            const isCollected = flat.buttonState === 'collected';
            const isFuture =
              dayOffset > 0 &&
              (flat.buttonState === 'collect' || flat.buttonState === 'deliver');
            const canRetryPickup =
              isFailed && flat.jobType === 'pickup' && dayOffset === 0;
            const disabled =
              isDelivered ||
              (isFailed && !canRetryPickup) ||
              isFuture ||
              resumingOrderId === flat.orderId;
            const canCall = Boolean(telHref(flat.customerPhone));
            const canFailPickup =
              flat.jobType === 'pickup' && flat.buttonState === 'collect' && dayOffset === 0;

            const isPickup = flat.jobType === 'pickup';
            const canShareItems = !flat.itemsFromEstimate && flat.itemSummary.length > 0;
            const amountLabel = orderAmountLabel(flat);
            const hasItems = flat.itemSummary.length > 0;
            const itemGroups = groupOrderListItems(flat.itemSummary, flat.itemsFromEstimate);
            const hiddenLineCount = Math.max(
              0,
              garmentLineCount(itemGroups) - PREVIEW_GARMENT_LINES,
            );
            const visibleGroups = previewGroups(itemGroups, Boolean(expandedItems[flat.jobId]));
            const detailsOpen = Boolean(openDetails[flat.jobId]);
            const canOpenDetails = hasItems || Boolean(flat.orderNumber) || canShareItems;

            return (
              <View
                key={`${flat.jobId}`}
                style={[styles.card, isPickup ? styles.cardPickup : styles.cardDelivery]}
              >
                <View style={styles.cardTop}>
                  <View style={styles.identity}>
                    <View style={styles.flatRow}>
                      <Text style={styles.flatLabel} numberOfLines={1}>
                        Flat {flat.flatNumber}
                      </Text>
                      <Pressable
                        style={[styles.iconBtn, !canCall && styles.iconBtnMuted]}
                        onPress={() => void callCustomer(flat.customerPhone)}
                        disabled={!canCall}
                        hitSlop={8}
                        accessibilityRole="button"
                        accessibilityLabel={canCall ? 'Call customer' : 'Phone not available'}
                      >
                        <MaterialCommunityIcons
                          name={canCall ? 'phone' : 'phone-outline'}
                          size={16}
                          color={canCall ? colors.brand.primary : colors.icon.secondary}
                        />
                      </Pressable>
                      {dayOffset === 0 &&
                      ((flat.jobType === 'pickup' && flat.buttonState === 'collect') ||
                        (flat.jobType === 'delivery' && flat.buttonState === 'deliver')) ? (
                        <NotifyPickupEtaButton orderId={flat.orderId} jobType={flat.jobType} />
                      ) : null}
                    </View>
                    <Text style={styles.customerName} numberOfLines={1}>
                      {flat.customerName || 'Name not available'}
                    </Text>
                  </View>
                  <Pressable
                    style={[
                      styles.actionButton,
                      isCollected && styles.actionButtonEdit,
                      isDelivered && styles.actionButtonDone,
                      isFailed && styles.actionButtonFailed,
                      isFuture && styles.actionButtonUpcoming,
                      disabled && styles.actionButtonDisabled,
                    ]}
                    onPress={() => handleAction(flat)}
                    disabled={disabled}
                  >
                    <Text
                      style={[
                        styles.actionText,
                        isCollected && styles.actionTextEdit,
                        isDelivered && styles.actionTextDone,
                        isFailed && styles.actionTextFailed,
                        isFuture && styles.actionTextUpcoming,
                      ]}
                    >
                      {resumingOrderId === flat.orderId
                        ? 'Opening…'
                        : actionLabel(flat.buttonState, dayOffset)}
                    </Text>
                  </Pressable>
                </View>

                <View style={styles.factRow}>
                  <Text style={styles.facts} numberOfLines={1}>
                    <Text style={isPickup ? styles.factPickup : styles.factDelivery}>
                      {isPickup ? 'Pickup' : 'Delivery'}
                    </Text>
                    {flat.garmentCount > 0 ? (
                      <Text style={styles.factQuiet}>
                        {' · '}
                        {flat.garmentCount} {flat.garmentCount === 1 ? 'item' : 'items'}
                      </Text>
                    ) : null}
                    {flat.itemsFromEstimate ? <Text style={styles.factQuiet}> · Estimate</Text> : null}
                    {amountLabel ? <Text style={styles.factAmount}> · {amountLabel}</Text> : null}
                  </Text>
                  <View style={styles.iconCluster}>
                    {canOpenDetails ? (
                      <Pressable
                        style={styles.iconBtn}
                        onPress={() => toggleDetails(flat.jobId)}
                        hitSlop={8}
                        accessibilityRole="button"
                        accessibilityState={{ expanded: detailsOpen }}
                        accessibilityLabel={detailsOpen ? 'Hide details' : 'More details'}
                      >
                        <MaterialCommunityIcons
                          name={detailsOpen ? 'chevron-up' : 'chevron-down'}
                          size={18}
                          color={colors.text.secondary}
                        />
                      </Pressable>
                    ) : null}
                  </View>
                </View>
                {canFailPickup ? (
                  <FailStopButton
                    compact
                    orderId={flat.orderId}
                    jobType="pickup"
                    onFailed={() => void load(true)}
                  />
                ) : null}

                {detailsOpen && (flat.orderNumber || canShareItems) ? (
                  <View style={styles.detailsRow}>
                    {flat.orderNumber ? (
                      <Text style={styles.detailsOrder} numberOfLines={1}>
                        #{flat.orderNumber}
                      </Text>
                    ) : null}
                    {canShareItems ? (
                      <Pressable
                        style={styles.shareAction}
                        onPress={() => shareCollectedItems(flat)}
                        hitSlop={8}
                        accessibilityRole="button"
                        accessibilityLabel="Share collected garments"
                      >
                        <MaterialCommunityIcons
                          name="share-variant-outline"
                          size={16}
                          color={colors.brand.primary}
                        />
                        <Text style={styles.shareLabel}>Share</Text>
                      </Pressable>
                    ) : null}
                  </View>
                ) : null}
                {detailsOpen && hasItems ? (
                  <View style={styles.itemsBlock}>
                    <View style={styles.itemsList}>
                      {visibleGroups.map((group, groupIndex) => (
                        <View
                          key={group.key}
                          style={groupIndex > 0 ? styles.serviceGroupNext : styles.serviceGroup}
                        >
                          {group.title ? (
                            <Text style={styles.serviceTitle}>{group.title}</Text>
                          ) : null}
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
                      {hiddenLineCount > 0 ? (
                        <Pressable
                          onPress={() => toggleItemList(flat.jobId)}
                          hitSlop={8}
                          accessibilityRole="button"
                          accessibilityState={{ expanded: Boolean(expandedItems[flat.jobId]) }}
                          accessibilityLabel={
                            expandedItems[flat.jobId]
                              ? 'Show fewer items'
                              : `Show ${hiddenLineCount} more items`
                          }
                        >
                          <Text style={styles.itemMore}>
                            {expandedItems[flat.jobId]
                              ? 'Show less'
                              : `+${hiddenLineCount} more`}
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>
                  </View>
                ) : null}
                {detailsOpen && !hasItems ? (
                  <Text style={styles.noItemsHint}>
                    {flat.jobType === 'pickup'
                      ? 'No estimate yet — set counts when collecting'
                      : 'No items listed'}
                  </Text>
                ) : null}

                {flat.specialInstructions ? (
                  <Text style={styles.instructions} numberOfLines={2}>
                    Note: {flat.specialInstructions}
                  </Text>
                ) : null}
              </View>
            );
          })}
          {flats.length === 0 && (
            <Text style={styles.empty}>No flats with jobs in this tower.</Text>
          )}
        </ScrollView>
      )}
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
  },
  back: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, textAlign: 'center', fontFamily: fonts.poppins.semibold, fontSize: 17, color: colors.text.heading },
  loader: { marginTop: spacing['2xl'] },
  list: { padding: spacing.lg, paddingBottom: spacing['2xl'] },
  card: {
    backgroundColor: colors.surface.elevated,
    borderRadius: radius.lg,
    padding: spacing.md,
    marginBottom: spacing.md,
    borderWidth: 1,
    borderColor: colors.border.default,
  },
  cardPickup: {
    borderLeftWidth: 3,
    borderLeftColor: colors.brand.accent,
  },
  cardDelivery: {
    borderLeftWidth: 3,
    borderLeftColor: colors.status.success.foreground,
  },
  cardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  identity: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  flatRow: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: spacing.xs,
    maxWidth: '100%',
  },
  flatLabel: {
    flexShrink: 1,
    fontFamily: fonts.poppins.semibold,
    fontSize: 16,
    lineHeight: 20,
    color: colors.text.heading,
  },
  customerName: {
    fontFamily: fonts.inter.medium,
    fontSize: 13,
    lineHeight: 18,
    color: colors.text.secondary,
  },
  factRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  facts: {
    flex: 1,
    minWidth: 0,
    fontFamily: fonts.inter.regular,
    fontSize: 13,
    lineHeight: 18,
    color: colors.text.secondary,
  },
  factPickup: {
    fontFamily: fonts.inter.semibold,
    color: colors.brand.accent,
  },
  factDelivery: {
    fontFamily: fonts.inter.semibold,
    color: colors.status.success.foreground,
  },
  factQuiet: {
    fontFamily: fonts.inter.regular,
    color: colors.text.secondary,
  },
  factAmount: {
    fontFamily: fonts.inter.semibold,
    color: colors.text.heading,
  },
  iconCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
    minWidth: 0,
    gap: spacing.xs,
  },
  iconBtn: {
    width: 32,
    height: 32,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface.background,
    borderWidth: 1,
    borderColor: colors.border.default,
  },
  iconBtnMuted: { opacity: 0.7 },
  detailsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  detailsOrder: {
    flex: 1,
    minWidth: 0,
    fontFamily: fonts.inter.medium,
    fontSize: 13,
    color: colors.text.heading,
  },
  shareAction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 32,
    paddingHorizontal: spacing.sm,
  },
  shareLabel: {
    fontFamily: fonts.inter.semibold,
    fontSize: 13,
    color: colors.brand.primary,
  },
  itemsBlock: {
    marginTop: spacing.sm,
    paddingTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border.divider,
  },
  itemsList: { gap: 2 },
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
    color: colors.text.primary,
    lineHeight: 18,
  },
  itemQty: {
    fontFamily: fonts.inter.semibold,
    fontSize: 13,
    color: colors.text.heading,
  },
  itemGarment: {
    fontFamily: fonts.inter.medium,
    fontSize: 13,
    color: colors.text.primary,
  },
  itemSub: {
    fontFamily: fonts.inter.regular,
    fontSize: 12,
    color: colors.text.muted,
  },
  itemMore: {
    fontFamily: fonts.inter.semibold,
    fontSize: 13,
    color: colors.brand.primary,
    marginTop: 4,
    paddingVertical: 4,
  },
  noItemsHint: {
    marginTop: spacing.xs,
    fontFamily: fonts.inter.regular,
    fontSize: 12,
    color: colors.text.muted,
  },
  instructions: {
    marginTop: spacing.sm,
    fontFamily: fonts.inter.regular,
    fontSize: 12,
    color: colors.text.secondary,
  },
  actionButton: {
    flexShrink: 0,
    backgroundColor: colors.brand.primary,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radius.md,
    minHeight: 32,
    justifyContent: 'center',
  },
  actionButtonEdit: {
    backgroundColor: colors.surface.background,
    borderWidth: 1,
    borderColor: colors.brand.primary,
  },
  actionButtonDone: {
    backgroundColor: colors.status.success.background,
    borderWidth: 1,
    borderColor: colors.status.success.foreground,
  },
  actionButtonFailed: {
    backgroundColor: colors.status.warning.background,
    borderWidth: 1,
    borderColor: colors.status.warning.foreground,
  },
  actionButtonUpcoming: {
    backgroundColor: colors.surface.background,
    borderWidth: 1,
    borderColor: colors.border.default,
  },
  actionButtonDisabled: { opacity: 0.9 },
  actionText: { fontFamily: fonts.inter.semibold, fontSize: 13, color: colors.brand.onPrimary },
  actionTextEdit: { color: colors.brand.primary },
  actionTextDone: { color: colors.status.success.foreground },
  actionTextFailed: { color: colors.status.warning.foreground },
  actionTextUpcoming: { color: colors.text.muted },
  empty: { textAlign: 'center', fontFamily: fonts.inter.regular, color: colors.text.muted, marginTop: spacing.xl },
});
