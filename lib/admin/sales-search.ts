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
