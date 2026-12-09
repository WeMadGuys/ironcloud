import {
  ITEM_AGE_OPTIONS,
  STAIN_AGE_OPTIONS,
  type GarmentExtraDetails,
  type ItemAge,
  type StainAge,
} from '@ironcloud/db';
import { useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { colors, radius, spacing, typographyScale } from '@ironcloud/ui';

type Draft = {
  itemAge: ItemAge | null;
  hasStains: boolean;
  stainAge: StainAge | null;
  express: boolean;
};

type Props = {
  visible: boolean;
  garmentName: string;
  initial: GarmentExtraDetails | null;
  onSave: (details: GarmentExtraDetails) => void;
  onClose: () => void;
};

const emptyDraft = (): Draft => ({
  itemAge: null,
  hasStains: false,
  stainAge: null,
  express: false,
});

function draftFrom(initial: GarmentExtraDetails | null): Draft {
  if (!initial) return emptyDraft();
  return {
    itemAge: initial.itemAge,
    hasStains: initial.hasStains,
    stainAge: initial.hasStains ? initial.stainAge : null,
    express: initial.express,
  };
}

export function ExtraDetailsModal({
  visible,
  garmentName,
  initial,
  onSave,
  onClose,
}: Props) {
  const insets = useSafeAreaInsets();
  const [draft, setDraft] = useState<Draft>(emptyDraft);

  useEffect(() => {
    if (visible) setDraft(draftFrom(initial));
  }, [visible, initial]);

  const canSave = draft.itemAge != null && (!draft.hasStains || draft.stainAge != null);

  const save = () => {
    if (!draft.itemAge) return;
    if (draft.hasStains && !draft.stainAge) return;
    onSave({
      itemAge: draft.itemAge,
      hasStains: draft.hasStains,
      stainAge: draft.hasStains ? draft.stainAge : null,
      express: draft.express,
    });
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <Pressable
        style={[
          styles.backdrop,
          {
            paddingTop: Math.max(insets.top, spacing.lg),
            paddingBottom: Math.max(insets.bottom, spacing.lg),
          },
        ]}
        onPress={onClose}
      >
        <Pressable style={styles.card} onPress={() => undefined}>
          <ScrollView
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
            bounces={false}
          >
            <Text style={styles.title}>Extra details</Text>
            <Text style={styles.garment}>{garmentName}</Text>

            <Text style={styles.label}>How old is the item?</Text>
            <View style={styles.choices}>
              {ITEM_AGE_OPTIONS.map((option) => {
                const selected = draft.itemAge === option.value;
                return (
                  <Pressable
                    key={option.value}
                    style={[styles.choice, selected && styles.choiceOn]}
                    onPress={() => setDraft((current) => ({ ...current, itemAge: option.value }))}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                  >
                    <Text style={[styles.choiceText, selected && styles.choiceTextOn]}>
                      {option.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <Text style={styles.label}>Any stains?</Text>
            <View style={styles.choices}>
              {([
                { value: false, label: 'No' },
                { value: true, label: 'Yes' },
              ] as const).map((option) => {
                const selected = draft.hasStains === option.value;
                return (
                  <Pressable
                    key={option.label}
                    style={[styles.choice, selected && styles.choiceOn]}
                    onPress={() =>
                      setDraft((current) => ({
                        ...current,
                        hasStains: option.value,
                        stainAge: option.value ? current.stainAge : null,
                      }))
                    }
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                  >
                    <Text style={[styles.choiceText, selected && styles.choiceTextOn]}>
                      {option.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {draft.hasStains ? (
              <>
                <Text style={styles.label}>How old is the stain?</Text>
                <View style={styles.choices}>
                  {STAIN_AGE_OPTIONS.map((option) => {
                    const selected = draft.stainAge === option.value;
                    return (
                      <Pressable
                        key={option.value}
                        style={[styles.choice, selected && styles.choiceOn]}
                        onPress={() =>
                          setDraft((current) => ({ ...current, stainAge: option.value }))
                        }
                        accessibilityRole="button"
                        accessibilityState={{ selected }}
                      >
                        <Text style={[styles.choiceText, selected && styles.choiceTextOn]}>
                          {option.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </>
            ) : null}

            <Text style={styles.label}>Express?</Text>
            <View style={styles.choices}>
              {([
                { value: false, label: 'No' },
                { value: true, label: 'Yes' },
              ] as const).map((option) => {
                const selected = draft.express === option.value;
                return (
                  <Pressable
                    key={option.label}
                    style={[styles.choice, selected && styles.choiceOn]}
                    onPress={() => setDraft((current) => ({ ...current, express: option.value }))}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                  >
                    <Text style={[styles.choiceText, selected && styles.choiceTextOn]}>
                      {option.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <Text style={styles.hint}>Express doubles this piece’s price.</Text>

            <Pressable
              style={[styles.saveBtn, !canSave && styles.saveDisabled]}
              onPress={save}
              disabled={!canSave}
              accessibilityRole="button"
              accessibilityLabel="Save extra details"
            >
              <Text style={styles.saveText}>Save</Text>
            </Pressable>
            <Pressable
              style={styles.cancelBtn}
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="Close without saving"
            >
              <Text style={styles.cancelText}>Cancel</Text>
            </Pressable>
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const { fontFamily } = typographyScale;
const fonts = fontFamily.native;

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.45)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
  },
  card: {
    width: '100%',
    maxWidth: 480,
    maxHeight: '100%',
    backgroundColor: colors.surface.elevated,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border.default,
  },
  content: {
    padding: spacing.lg,
    gap: spacing.sm,
  },
  title: {
    fontFamily: fonts.poppins.semibold,
    fontSize: 18,
    color: colors.text.heading,
  },
  garment: {
    fontFamily: fonts.inter.medium,
    fontSize: 14,
    color: colors.text.secondary,
    marginBottom: spacing.sm,
  },
  label: {
    fontFamily: fonts.inter.semibold,
    fontSize: 14,
    color: colors.text.heading,
    marginTop: spacing.sm,
  },
  choices: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  choice: {
    flexGrow: 1,
    flexBasis: '30%',
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border.default,
    backgroundColor: colors.surface.background,
  },
  choiceOn: {
    borderColor: colors.brand.primary,
    backgroundColor: colors.brand.accentMuted,
  },
  choiceText: {
    fontFamily: fonts.inter.medium,
    fontSize: 14,
    color: colors.text.heading,
  },
  choiceTextOn: {
    color: colors.brand.primary,
  },
  hint: {
    fontFamily: fonts.inter.regular,
    fontSize: 12,
    color: colors.text.muted,
  },
  saveBtn: {
    marginTop: spacing.md,
    backgroundColor: colors.brand.primary,
    borderRadius: radius.lg,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveDisabled: { opacity: 0.5 },
  saveText: {
    fontFamily: fonts.poppins.semibold,
    fontSize: 16,
    color: colors.brand.onPrimary,
  },
  cancelBtn: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelText: {
    fontFamily: fonts.inter.medium,
    fontSize: 15,
    color: colors.text.secondary,
  },
});
