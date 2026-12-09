const WETRAVEL_API_URL = process.env.WETRAVEL_API_URL || 'https://api.wetravel.com/v3';
const WETRAVEL_AUTH_URL = process.env.WETRAVEL_AUTH_URL || (() => {
  try {
    const parsed = new URL(WETRAVEL_API_URL);
    return `${parsed.origin}/v2/auth/tokens/access`;
  } catch {
    return 'https://api.wetravel.com/v2/auth/tokens/access';
  }
})();

const partnerApiKey = process.env.WETRAVEL_API_KEY || process.env.WETRAVEL_API_TOKEN;
let cachedAccessToken: { value: string; expiresAt: number } | null = null;

export const wetravelEnabled = Boolean(partnerApiKey);

export async function getWeTravelAccessToken() {
  if (!partnerApiKey) throw new Error('Falta configurar WETRAVEL_API_KEY.');
  if (cachedAccessToken && cachedAccessToken.expiresAt > Date.now() + 60_000) return cachedAccessToken.value;

  const response = await fetch(WETRAVEL_AUTH_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${partnerApiKey}`, 'Content-Type': 'application/json' },
    cache: 'no-store',
    signal: AbortSignal.timeout(8_000),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`WeTravel no pudo emitir un access token (${response.status}).`);
  const value = String(payload?.access_token || payload?.token || '').trim();
  if (!value) throw new Error('WeTravel no devolvió access_token.');
  const expiresIn = Math.max(60, Number(payload?.expires_in ?? 3600) || 3600);
  cachedAccessToken = { value, expiresAt: Date.now() + expiresIn * 1000 };
  return value;
}

function asDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : new Date().toISOString().slice(0, 10);
}

export async function createWeTravelPaymentLink(input: {
  title: string;
  externalId: string;
  date: string;
  currency: string;
  amountMinor: number;
  description?: string;
}) {
  const accessToken = await getWeTravelAccessToken();
  const startDate = asDate(input.date);
  const body = {
    title: input.title.slice(0, 255),
    external_id: input.externalId.slice(0, 255),
    start_date: startDate,
    end_date: startDate,
    currency: input.currency.toUpperCase(),
    participant_fees: process.env.WETRAVEL_PARTICIPANT_FEES || 'service',
    package: {
      price: Math.max(1, Math.round(input.amountMinor)),
    },
  };
  const response = await fetch(`${WETRAVEL_API_URL.replace(/\/$/, '')}/payment_links`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`WeTravel rechazó el payment link (${response.status}): ${JSON.stringify(payload)}`);
  const resource = payload?.data && typeof payload.data === 'object' ? payload.data : payload;
  const url = resource?.checkout_url || resource?.url || resource?.payment_url || resource?.payment_link || resource?.link;
  if (!url) throw new Error('WeTravel no devolvió la URL del payment link.');
  return { url: String(url), id: String(resource.id || resource.uuid || ''), raw: payload };
}

/** Bookings remain on API v2 even for Payment Links created through v3. */
export async function getWeTravelCheckoutBookings(linkId: string) {
  const token = await getWeTravelAccessToken();
  const url = new URL(`/v2/bookings/trips/${encodeURIComponent(linkId)}/bookings`, WETRAVEL_API_URL);
  const read = async (endpoint: URL) => {
    const response = await fetch(endpoint, {
      headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: AbortSignal.timeout(8_000),
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`WeTravel no pudo consultar las reservas (${response.status}).`);
    return response.json();
  };
  const summary = await read(url);
  if (!summary) return null;
  if (!Array.isArray(summary.data) || typeof summary.pagination?.has_next !== 'boolean') {
    throw new Error('WeTravel devolvió un listado de reservas no verificable.');
  }
  if (summary.pagination.has_next || summary.data.length > 1) return { multiple: true } as const;
  const buyerId = summary.data[0]?.buyer_id;
  if (!summary.data.length) return { multiple: false, orders: [], buyer: null } as const;
  if (!/^\d+$/.test(String(buyerId ?? ''))) throw new Error('WeTravel no identificó al comprador.');
  url.pathname += `/${encodeURIComponent(buyerId)}`;
  const detail = await read(url);
  if (!detail || !Array.isArray(detail.orders)) throw new Error('WeTravel no devolvió los pedidos del comprador.');
  return { multiple: false, orders: detail.orders, buyer: detail.buyer ?? summary.data[0].buyer ?? null } as const;
}
