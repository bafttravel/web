import { NextResponse } from 'next/server';
import { Timestamp } from 'firebase-admin/firestore';
import { z } from 'zod';
import { adminAuth, adminDb } from '@/lib/firebaseAdmin';
import { adminEmails, findVendorAuthUser, sendAccountPasswordLink, VENDORS_COLLECTION } from '@/lib/vendor-admin';

export const runtime = 'nodejs';

const schema = z.object({ email: z.string().trim().toLowerCase().email() });
const cooldownMs = 60_000;

export async function POST(request: Request) {
  // Use the same response for known, unknown and disabled accounts.
  const response = NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  const db = adminDb;
  const auth = adminAuth;
  if (!parsed.success || !db || !auth) return response;
  const { email } = parsed.data;
  if (adminEmails().includes(email)) return response;

  try {
    const matches = await db.collection(VENDORS_COLLECTION).where('email', '==', email).limit(2).get();
    if (matches.size !== 1) return response;
    const vendor = matches.docs[0];
    if (vendor.get('active') !== true) return response;

    const user = await findVendorAuthUser(auth, email);
    if (!user || user.disabled) return response;

    const reserved = await db.runTransaction(async (tx) => {
      const current = (await tx.get(vendor.ref)).data();
      if (!current?.active || current.email !== email || (current.authUid && current.authUid !== user.uid)) return false;
      const previous = current.passwordResetRequestedAt;
      const now = Timestamp.now();
      if (previous instanceof Timestamp && now.toMillis() - previous.toMillis() < cooldownMs) return false;
      tx.update(vendor.ref, { passwordResetRequestedAt: now });
      return true;
    });
    if (reserved) await sendAccountPasswordLink(auth, email, 'reset');
  } catch (error) {
    console.error('[vendedores] No se pudo procesar la recuperación de acceso', (error as { code?: string })?.code);
  }
  return response;
}
