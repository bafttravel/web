import { createCipheriv, createDecipheriv, createHmac, timingSafeEqual } from 'node:crypto';

const lifetimeMs = 365 * 24 * 60 * 60 * 1000;
const context = Buffer.from('baft:reservation-status:v1');

function key(purpose: string) {
  const secret = process.env.RESERVATION_STATUS_LINK_SECRET?.trim();
  if (!secret || !/^[A-Za-z0-9_-]{43}$/.test(secret)) {
    throw new Error('Configurá RESERVATION_STATUS_LINK_SECRET con 32 bytes aleatorios en base64url.');
  }
  return createHmac('sha256', Buffer.from(secret, 'base64url')).update(context).update(purpose).digest();
}

function recipientFingerprint(email: unknown, version: unknown) {
  return createHmac('sha256', key('recipient'))
    .update(JSON.stringify([String(email ?? '').trim().toLowerCase(), String(version ?? '')]))
    .digest();
}

export function reservationStatusUrl(id: string, email: string, version: unknown, issueAtMs: number) {
  const site = process.env.NEXT_PUBLIC_SITE_URL;
  if (!site) throw new Error('Configurá NEXT_PUBLIC_SITE_URL para enviar enlaces de reservas.');
  const url = new URL('/consultar-reserva/detalle', site);
  const payload = Buffer.from(JSON.stringify({
    id,
    exp: issueAtMs + lifetimeMs,
    recipient: recipientFingerprint(email, version).toString('base64url'),
  }));
  // Derive the nonce with a separate key so identical job retries produce the same link.
  const nonce = createHmac('sha256', key('nonce')).update(payload).digest().subarray(0, 12);
  const cipher = createCipheriv('aes-256-gcm', key('encryption'), nonce);
  cipher.setAAD(context);
  const encrypted = Buffer.concat([cipher.update(payload), cipher.final()]);
  url.hash = Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString('base64url');
  return url.toString();
}

export function readReservationStatusToken(token: string) {
  const encryptionKey = key('encryption');
  if (!/^[A-Za-z0-9_-]{40,768}$/.test(token)) return null;
  try {
    const bytes = Buffer.from(token, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey, bytes.subarray(0, 12));
    decipher.setAAD(context);
    decipher.setAuthTag(bytes.subarray(12, 28));
    const payload = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString());
    if (typeof payload.id !== 'string' || !/^[\w-]{1,128}$/.test(payload.id) ||
        !Number.isSafeInteger(payload.exp) || payload.exp <= Date.now() ||
        typeof payload.recipient !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(payload.recipient)) return null;
    return { id: payload.id as string, recipient: Buffer.from(payload.recipient, 'base64url') };
  } catch {
    return null;
  }
}

export function matchesReservationRecipient(recipient: Buffer, email: unknown, version: unknown) {
  return Boolean(String(email ?? '').trim()) && timingSafeEqual(recipient, recipientFingerprint(email, version));
}
