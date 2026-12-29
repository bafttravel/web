type ExtraPrice = { amount?: unknown; scope?: unknown; id?: unknown; unitAmount?: unknown; label?: string; source?: string | null };

export function reservationExtraUnitAmount(extra: ExtraPrice, people: number) {
  if (extra.scope !== 'per_person') return Number(extra.amount);
  if (typeof extra.unitAmount === 'number') return extra.unitAmount;
  // Original reservation totals store unit prices; edited lines have an ID and store a subtotal.
  return Number(extra.amount) / (extra.id ? Math.max(1, people) : 1);
}

export function reservationExtraLineAmount(extra: ExtraPrice, people: number) {
  const unit = reservationExtraUnitAmount(extra, people);
  return Number.isFinite(unit) ? unit * (extra.scope === 'per_person' ? people : 1) : 0;
}
