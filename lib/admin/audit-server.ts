import { isIP } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import { FieldValue, type Firestore, type Transaction, type WriteBatch } from 'firebase-admin/firestore';
import type { AuditActor, AuditChange, AuditEventInput } from './audit';

export const auditCollection = 'adminAuditEvents';

export function auditActor(
  request: Request, user: { uid?: unknown; localId?: unknown; email?: unknown; role?: AuditActor['role'] },
  role: AuditActor['role'] = user.role ?? 'admin',
): AuditActor {
  const uid = user.uid ?? user.localId;
  const forwarded = process.env.VERCEL === '1' ? request.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim() : null;
  return {
    uid: typeof uid === 'string' ? uid : null,
    email: typeof user.email === 'string' ? user.email : null,
    role,
    ip: forwarded && isIP(forwarded) ? forwarded : null,
    browser: request.headers.get('user-agent')?.slice(0, 512) || null,
  };
}

const protectedField = /password|contrase(?:na|ña)|(?:api|private|secret)[_-]?key|secret|token|cookie|authorization|credential|(?:private|status).?link|(?:card|tarjeta)[_-]?(?:number|numero|cvc|cvv)|(?:^|customer|passenger|identity|(?:[._-]))(?:document(?:o|Number|Id|Normalized)?|passport(?:Number)?|dni(?:Normalized)?)$|dni$/i;
const technicalField = /^(updatedAt|createdAt|fechaCreacion|financeVersion|statusHistory)$/;

function auditValue(value: unknown, depth = 0): unknown {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') return (/^https?:\/\//i.test(value) ? value.split(/[?#]/, 1)[0] : value).slice(0, 400);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  if (typeof value !== 'object') return null;
  if ('toDate' in value && typeof value.toDate === 'function') return auditValue(value.toDate(), depth);
  if (depth >= 4) return 'Detalle no incluido';
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => {
    const entry = auditValue(item, depth + 1);
    return Array.isArray(entry) ? { items: entry } : entry;
  });
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return 'Valor interno';
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b, 'es')).slice(0, 30)
    .map(([key, entry]) => [key, protectedField.test(key) ? 'Oculto' : auditValue(entry, depth + 1)]));
}

export function auditChanges(before: object | null = null, after: object | null = null): AuditChange[] {
  const left = (before ?? {}) as Record<string, unknown>;
  const right = (after ?? {}) as Record<string, unknown>;
  return [...new Set([...Object.keys(left), ...Object.keys(right)])]
    .filter((field) => !technicalField.test(field))
    .flatMap((field) => {
      if (isDeepStrictEqual(left[field] ?? null, right[field] ?? null)) return [];
      if (protectedField.test(field)) {
        return [{ field, before: left[field] == null ? null : 'Oculto', after: right[field] == null ? null : 'Oculto' }];
      }
      return [{ field, before: auditValue(left[field]), after: auditValue(right[field]) }];
    }).slice(0, 45);
}

// Excursions support 300 hotels. Keep each commercial array below the general
// audit sanitizer's 20-item limit, including changes near the end of the list.
function excursionChanges(before?: object | null, after?: object | null) {
  function split(value?: object | null) {
    const { operations, ...product } = (value ?? {}) as { operations?: Record<string, unknown> };
    const fields: Record<string, unknown> = {};
    for (const [key, data] of Object.entries(operations ?? {})) {
      if (technicalField.test(key)) continue;
      if (!Array.isArray(data)) fields[`operations.${key}`] = data;
      else for (let i = 0; i < data.length; i += 20) fields[`operations.${key}.${i + 1}`] = data.slice(i, i + 20);
    }
    return { fields, product };
  }
  const previous = split(before);
  const current = split(after);
  return [...auditChanges(previous.fields, current.fields), ...auditChanges(previous.product, current.product)];
}

function eventData(actor: AuditActor, input: AuditEventInput) {
  const { before, after, ...event } = input;
  return { ...event, label: event.label?.slice(0, 180) || event.recordId, actor,
    changes: input.module === 'excursions' ? excursionChanges(before, after) : auditChanges(before, after),
    recordedAt: FieldValue.serverTimestamp() };
}

export function appendAuditEvent(db: Firestore, tx: Transaction | WriteBatch, actor: AuditActor, input: AuditEventInput, eventId?: string) {
  const collection = db.collection(auditCollection);
  tx.create(eventId ? collection.doc(eventId) : collection.doc(), eventData(actor, input));
}

export async function recordAuditEvent(db: Firestore, actor: AuditActor, input: AuditEventInput) {
  await db.collection(auditCollection).add(eventData(actor, input));
}
