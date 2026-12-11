import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { appendAuditEvent, auditActor } from '@/lib/admin/audit-server';
import { ADMIN_EMAIL, SITE_NAME, SITE_URL } from '@/lib/constants';
import { adminAuth, adminDb } from '@/lib/firebaseAdmin';
import { getFromEmail, resend } from '@/lib/resend';
import { adminEmails, findVendorAuthUser, VENDORS_COLLECTION } from '@/lib/vendor-admin';

export const runtime = 'nodejs';

const roleSchema = z.enum(['admin', 'vendor']);
const entrySchema = z.enum(['admin', 'vendor', 'auto']);
const emailSchema = z.string().trim().toLowerCase().email().max(254);
const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('request'), role: entrySchema, email: emailSchema, dni: z.string().trim().min(1).max(200) }),
  z.object({ action: z.literal('confirm'), role: entrySchema, email: emailSchema, token: z.string().regex(/^[a-f0-9]{64}\.[a-f0-9]{64}$/) }),
]);
type Role = z.infer<typeof roleSchema>;
type Account = { role: Role; email: string; uid: string };
type Challenge = Account & { expiresAt: number; profileId: string };

const noStore = { 'Cache-Control': 'no-store' };
const validForMs = 10 * 60_000;
const retryAfterMs = 60_000;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const profiles = (db: Firestore, role: Role) => role === 'admin' ? db.collection('config') : db.collection(VENDORS_COLLECTION);

function signature(key: string, nonce: string, challenge: Challenge) {
  return createHmac('sha256', key).update(JSON.stringify([
    'baft:dni-login:v1', nonce, challenge.role, challenge.email, challenge.uid, challenge.profileId, challenge.expiresAt,
  ])).digest();
}

function matchesDni(stored: unknown, supplied: string) {
  const normalize = (value: string) => /^[\d.\s-]+$/.test(value) ? value.replace(/\D/g, '') : value.trim();
  const value = normalize(String(stored ?? '').trim());
  return value.length > 0 && value === normalize(supplied);
}

function allowedEmail(role: Role, email: string) {
  return role === 'admin' ? email === ADMIN_EMAIL && adminEmails().includes(email) : !adminEmails().includes(email) && email !== ADMIN_EMAIL;
}

export async function POST(request: Request) {
  const denied = NextResponse.json({ error: 'El enlace venció o ya fue usado. Solicitá otro desde el login.' }, { status: 400, headers: noStore });
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin && origin !== new URL(SITE_URL).origin) return denied;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return denied;

  const auth = adminAuth;
  const db = adminDb;
  const signingKey = process.env.RESEND_API_KEY?.trim();
  if (!auth || !db || !resend || !signingKey) {
    return NextResponse.json({ error: 'El ingreso con DNI no está disponible en este momento.' }, { status: 503, headers: noStore });
  }

  const input = parsed.data;
  const role: Role = input.role === 'auto' ? (input.email === ADMIN_EMAIL ? 'admin' : 'vendor') : input.role;
  const attempts = db.collection('portalDniAccess');
  try {
    if (input.action === 'request') {
      const acknowledged = NextResponse.json({ ok: true }, { headers: noStore });
      if (!allowedEmail(role, input.email)) return acknowledged;
      const collection = profiles(db, role);
      const profile = role === 'admin' ? await collection.doc('adminAuth').get()
        : (await collection.where('email', '==', input.email).limit(1).get()).docs[0];
      const data = profile?.data();
      if (!profile || !data || String(data.email ?? ADMIN_EMAIL).toLowerCase() !== input.email ||
          (role === 'vendor' && !data.active) ||
          !matchesDni(data.dni ?? data.normalizedDni, input.dni)) return acknowledged;

      const account = await findVendorAuthUser(auth, input.email);
      if (!account || account.disabled || account.multiFactor?.enrolledFactors.length ||
          (data.authUid && data.authUid !== account.uid)) return acknowledged;
      const now = Date.now();
      const nonce = randomBytes(32).toString('hex');
      const challenge: Challenge = { role, email: input.email, uid: account.uid, profileId: profile.id, expiresAt: now + validForMs };
      const limit = attempts.doc(`limit-${hash(`${role}:${input.email}`)}`);
      const challengeRef = attempts.doc(hash(nonce));
      const reserved = await db.runTransaction(async (tx) => {
        const current = await tx.get(limit);
        const prior = current.get('nextRequestAt');
        if (prior instanceof Timestamp && prior.toMillis() > now) return false;
        const previousId = current.get('challengeId');
        if (typeof previousId === 'string' && /^[a-f0-9]{64}$/.test(previousId)) tx.delete(attempts.doc(previousId));
        tx.set(limit, { nextRequestAt: Timestamp.fromMillis(now + retryAfterMs), challengeId: challengeRef.id });
        tx.create(challengeRef, challenge);
        return true;
      });
      if (!reserved) return acknowledged;
      const url = new URL(input.role === 'vendor' ? '/vendedor/login/dni' : '/admin/login/dni', SITE_URL);
      url.hash = `${nonce}.${signature(signingKey, nonce, challenge).toString('hex')}`;
      const result = await resend.emails.send({
        from: `${SITE_NAME} <${getFromEmail(false)}>`, to: input.email, subject: 'Confirmá tu ingreso a BAFT',
        text: `Confirmá tu inicio de sesión con este enlace de un solo uso, válido por 10 minutos:\n\n${url}\n\nSi no lo solicitaste, ignorá este correo.`,
      });
      if (result.error) console.error('[acceso DNI] No se pudo enviar el correo', result.error.name);
      return acknowledged;
    }

    const [nonce, proof] = input.token.split('.');
    const providedProof = Buffer.from(proof, 'hex');
    const ref = attempts.doc(hash(nonce));
    const stored = (await ref.get()).data() as Challenge | undefined;
    if (!stored || stored.role !== role || stored.email !== input.email || !allowedEmail(role, input.email) ||
        !Number.isFinite(stored.expiresAt) || stored.expiresAt <= Date.now() ||
        !timingSafeEqual(signature(signingKey, nonce, stored), providedProof)) return denied;
    const account = await findVendorAuthUser(auth, stored.email);
    if (!account || account.uid !== stored.uid || account.disabled || account.multiFactor?.enrolledFactors.length) return denied;

    const consumed = await db.runTransaction(async (tx) => {
      const current = (await tx.get(ref)).data() as Challenge | undefined;
      if (!current || current.expiresAt <= Date.now() ||
          !timingSafeEqual(signature(signingKey, nonce, current), providedProof)) return false;
      const profile = (await tx.get(profiles(db, stored.role).doc(stored.profileId))).data();
      if (!profile || String(profile.email ?? ADMIN_EMAIL).toLowerCase() !== stored.email ||
          (profile.authUid && profile.authUid !== stored.uid) || (stored.role === 'vendor' && !profile.active)) return false;
      tx.delete(ref);
      appendAuditEvent(db, tx, auditActor(request, account, stored.role), {
        module: 'users', action: 'session', recordId: account.uid, label: 'Confirmación de ingreso por correo',
        after: { method: 'DNI y correo' },
      });
      return true;
    });
    if (!consumed) return denied;
    return NextResponse.json({ customToken: await auth.createCustomToken(account.uid), role }, { headers: noStore });
  } catch (error) {
    console.error('[acceso DNI] No se pudo procesar la solicitud', (error as { code?: string })?.code);
    if (input.action === 'request') return NextResponse.json({ ok: true }, { headers: noStore });
    return denied;
  }
}
