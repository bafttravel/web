/** Display labels only; stored payment identifiers remain unchanged. */
const paymentMethodLabels: Record<string, string> = {
  cash: 'Efectivo', efectivo: 'Efectivo', transfer: 'Transferencia', transferencia: 'Transferencia',
  card: 'Tarjeta', tarjeta: 'Tarjeta', mercadopago: 'Mercado Pago', wetravel: 'WeTravel',
  credit_balance: 'Saldo a favor', saldo_a_favor: 'Saldo a favor', admin: 'Medio por identificar',
};

export function paymentMethodLabel(method: string): string {
  return Object.hasOwn(paymentMethodLabels, method) ? paymentMethodLabels[method] : 'Otro medio';
}
