export function normalizeSalesReservationCode(value: string): string | null {
  const code = value.trim().replace(/^#\s*/, '').toUpperCase();
  if (!/^[A-Z0-9_-]{1,80}$/.test(code)) return null;
  return /^\d+$/.test(code) ? code.replace(/^0+(?=\d)/, '').padStart(6, '0') : code;
}

export function salesReservationCodeQuery(value: string): string | null {
  const term = value.trim();
  return /^(?:#|\d+$|[A-Z]+-)/i.test(term) ? normalizeSalesReservationCode(term) : null;
}

export function salesReservationCodeValues(code: string): Array<string | number> {
  if (!/^\d+$/.test(code)) return [code];
  const unpadded = code.replace(/^0+(?=\d)/, '');
  const numeric = Number(unpadded);
  return [...new Set([code, unpadded, ...(Number.isSafeInteger(numeric) ? [numeric] : [])])];
}

export const salesExtrasFilters = ['all', 'with', 'without'] as const;
export type SalesExtrasFilter = typeof salesExtrasFilters[number];

export function matchesSalesExtras(filter: SalesExtrasFilter, query: string, labels: string[], hasExtras: boolean) {
  if ((filter === 'with' && !hasExtras) || (filter === 'without' && hasExtras)) return false;
  const normalize = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('es').trim();
  const term = normalize(query);
  return !term || labels.some((label) => normalize(label).includes(term));
}
