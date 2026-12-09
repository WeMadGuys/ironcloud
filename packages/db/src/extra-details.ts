export const ITEM_AGE_OPTIONS = [
  { value: '1_to_5', label: '1 to 5' },
  { value: '5_plus', label: '5 plus' },
] as const;

export const STAIN_AGE_OPTIONS = [
  { value: '1', label: '1' },
  { value: '2', label: '2' },
  { value: '3_plus', label: '3+' },
] as const;

export type ItemAge = (typeof ITEM_AGE_OPTIONS)[number]['value'];
export type StainAge = (typeof STAIN_AGE_OPTIONS)[number]['value'];

export type GarmentExtraDetails = {
  itemAge: ItemAge;
  hasStains: boolean;
  stainAge: StainAge | null;
  express: boolean;
};

export function itemAgeLabel(age: ItemAge): string {
  return age === '5_plus' ? '5 plus' : '1 to 5';
}

export function stainAgeLabel(age: StainAge): string {
  return age === '3_plus' ? '3+' : age;
}

export function parseGarmentExtraDetails(value: unknown): GarmentExtraDetails | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (row.itemAge !== '1_to_5' && row.itemAge !== '5_plus') return null;
  const hasStains = row.hasStains === true;
  let stainAge: StainAge | null = null;
  if (hasStains) {
    if (row.stainAge !== '1' && row.stainAge !== '2' && row.stainAge !== '3_plus') return null;
    stainAge = row.stainAge;
  }
  return {
    itemAge: row.itemAge,
    hasStains,
    stainAge,
    express: row.express === true,
  };
}

/** Catalog price, or twice that price when the piece is express. */
export function pieceUnitPrice(
  catalogUnitPrice: number,
  details: Pick<GarmentExtraDetails, 'express'> | null | undefined,
): number {
  const base = Number(catalogUnitPrice);
  if (!Number.isFinite(base) || base <= 0) return 0;
  const charged = details?.express ? base * 2 : base;
  return Math.round(charged * 100) / 100;
}

export function formatExtraDetailsSummary(details: GarmentExtraDetails): string {
  const stains = details.hasStains
    ? `Stains yes, ${details.stainAge ? stainAgeLabel(details.stainAge) : '—'}`
    : 'Stains no';
  return `Age ${itemAgeLabel(details.itemAge)} · ${stains} · Express ${details.express ? 'yes' : 'no'}`;
}
