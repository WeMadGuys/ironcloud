import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, radius, spacing, typographyScale } from '@ironcloud/ui';

import { NotifyPickupEtaButton } from './NotifyPickupEtaButton';

type Props = {
  name: string | null;
  phone?: string | null;
  note?: string | null;
  orderId?: string | null;
  jobType?: 'pickup' | 'delivery';
  showNotify?: boolean;
};

function telHref(phone: string | null | undefined): string | null {
  if (!phone?.trim()) return null;
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 10) return null;
  return `tel:+91${digits.slice(-10)}`;
}

const { fontFamily } = typographyScale;
const fonts = fontFamily.native;

export function StopSummary({
  name,
  phone,
  note,
  orderId,
  jobType = 'pickup',
  showNotify = false,
}: Props) {
  const href = telHref(phone);
  const canCall = Boolean(href);
  const trimmedNote = note?.trim() || '';

  return (
    <View style={styles.card}>
      <View style={styles.row}>
        <View style={styles.copy}>
          <Text style={styles.name} numberOfLines={2}>
            {name?.trim() || 'Name not available'}
          </Text>
        </View>
        <View style={styles.actions}>
          <Pressable
            style={[styles.iconBtn, !canCall && styles.iconBtnMuted]}
            onPress={() => {
              if (href) void Linking.openURL(href);
            }}
            disabled={!canCall}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={canCall ? 'Call customer' : 'Phone not available'}
          >
            <MaterialCommunityIcons
              name={canCall ? 'phone' : 'phone-outline'}
              size={18}
              color={canCall ? colors.brand.primary : colors.icon.secondary}
            />
          </Pressable>
          {showNotify && orderId ? (
            <NotifyPickupEtaButton orderId={orderId} jobType={jobType} />
          ) : null}
        </View>
      </View>
      {trimmedNote ? (
        <Text style={styles.note}>
          <Text style={styles.noteLabel}>Note · </Text>
          {trimmedNote}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface.elevated,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border.default,
    padding: spacing.md,
    gap: spacing.sm,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  copy: { flex: 1, minWidth: 0, gap: 2 },
  name: {
    fontFamily: fonts.inter.semibold,
    fontSize: 16,
    lineHeight: 22,
    color: colors.text.heading,
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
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
  note: {
    fontFamily: fonts.inter.regular,
    fontSize: 13,
    lineHeight: 18,
    color: colors.text.primary,
  },
  noteLabel: {
    fontFamily: fonts.inter.semibold,
    fontSize: 13,
    color: colors.text.secondary,
  },
});
