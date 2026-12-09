type CheckoutPrice = {
  cartItemId?: string;
  packageTitle: string;
  date?: string;
  people: number;
  peopleAdults?: number | null;
  peopleMinors?: number | null;
  unitAmount: number;
  unitAmountAdults?: number;
  unitAmountMinors?: number;
  image?: string | null;
  selectedExtras?: { label?: string; amount?: number; scope?: string | null }[] | null;
};

export function mercadoPagoCheckoutItems(item: CheckoutPrice, currency: string, index = 0) {
  const adults = item.peopleAdults ?? item.people;
  const minors = item.peopleMinors ?? 0;
  const adultAmount = item.unitAmountAdults ?? item.unitAmount;
  const minorAmount = item.unitAmountMinors ?? item.unitAmount;
  const id = item.cartItemId || `item-${index}`;
  const date = item.date && item.date !== 'sin-fecha' ? `Salida ${item.date} · ` : '';
  const base = {
    currency_id: currency,
    picture_url: item.image ?? undefined,
  };
  const fares = minors > 0 && minorAmount !== adultAmount
    ? [{ suffix: '-adult', label: 'Adultos', quantity: adults, amount: adultAmount },
      { suffix: '-minor', label: 'Menores', quantity: minors, amount: minorAmount }]
    : [{ suffix: '', label: '', quantity: item.people, amount: adultAmount }];
  const passengers = fares.filter(({ quantity, amount }) => quantity > 0 && amount > 0).map(({ suffix, label, quantity, amount }) => ({
    ...base,
    id: id + suffix,
    title: label ? `${item.packageTitle} (${label})` : item.packageTitle,
    description: label ? `${date}${label} (${quantity})` : `${date || 'Reserva para '}${quantity} persona${quantity === 1 ? '' : 's'}`,
    quantity,
    unit_price: amount / 100,
  }));
  const extras = (item.selectedExtras ?? []).flatMap((extra, extraIndex) => {
    const title = String(extra.label ?? '').trim();
    const amount = Number(extra.amount ?? 0);
    if (!title || !Number.isSafeInteger(amount) || amount <= 0) return [];
    return [{ id: `${id}-extra-${extraIndex}`, title, description: item.packageTitle, currency_id: currency,
      quantity: extra.scope === 'per_booking' ? 1 : item.people, unit_price: amount / 100 }];
  });
  return [...passengers, ...extras];
}

export function mercadoPagoItemsAmount(items: { unit_price: number; quantity: number }[]) {
  return items.reduce((total, { unit_price, quantity }) => total + Math.round(unit_price * 100) * quantity, 0);
}
