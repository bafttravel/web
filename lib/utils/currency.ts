/**
 * Obtiene el símbolo de la moneda
 */
export function getCurrencySymbol(moneda: 'USD' | 'ARS' | 'EUR'): string {
  const symbols = {
    USD: '$',
    ARS: '$',
    EUR: '€',
  };
  return symbols[moneda] || '$';
}

/**
 * Formatea un precio con su moneda
 */
export function formatPrice(precio: number, moneda: 'USD' | 'ARS' | 'EUR'): string {
  const symbol = getCurrencySymbol(moneda);
  const formattedNumber = precio.toLocaleString('es-AR');
  
  if (moneda === 'EUR') {
    return `${symbol}${formattedNumber}`;
  }
  
  return `${moneda} ${symbol}${formattedNumber}`;
}

/**
 * Formatea un precio mostrando solo el símbolo sin código de moneda
 */
export function formatPriceWithSymbol(precio: number, moneda: 'USD' | 'ARS' | 'EUR'): string {
  const symbol = getCurrencySymbol(moneda);
  return `${symbol}${precio.toLocaleString('es-AR')}`;
}

export function fractionDigitsForCents(amount: number): Intl.NumberFormatOptions {
  return { minimumFractionDigits: amount % 100 === 0 ? 0 : 2, maximumFractionDigits: 2 };
}

export function formatSaleAmount(cents: number, currency: string): string {
  const amount = Number(cents) || 0;
  const value = amount / 100;
  const code = String(currency || 'ARS').toUpperCase();
  const digits = fractionDigitsForCents(amount);
  if (code === 'ARS') return `$${value.toLocaleString('es-AR', digits)}`;
  if (code === 'BRL') return `R$ ${value.toLocaleString('pt-BR', digits)}`;
  if (code === 'USD') return `USD ${value.toLocaleString('en-US', digits)}`;
  return `${value.toLocaleString('es-AR', digits)} ${code}`;
}

