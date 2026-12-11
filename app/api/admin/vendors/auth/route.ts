import { NextResponse } from 'next/server';
import { appendAuditEvent, auditActor, recordAuditEvent } from '@/lib/admin/audit-server';
import { z } from 'zod';
import { Timestamp } from 'firebase-admin/firestore';
import { isReservedSuperAdmin } from '@/lib/auth/access-server';
import {
  VENDORS_COLLECTION,
  createVendorAuthUser,
  errorMessage,
  findVendorAuthUser,
  guardAdmin,
  sendAccountPasswordLink,
} from '@/lib/vendor-admin';

export const runtime = 'nodejs';

const schema = z.object({
  action: z.enum(['create', 'reset', 'disable', 'enable']),
  vendorId: z.string().min(1),
});

export async function POST(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const { auth, db } = guard;

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Datos inválidos' }, { status: 400 });
  const { action, vendorId } = parsed.data;

  const ref = db.collection(VENDORS_COLLECTION).doc(vendorId);
  const snap = await ref.get();
  if (!snap.exists) return NextResponse.json({ error: 'Vendedor no encontrado' }, { status: 404 });
  const vendor = snap.data()!;
  const email = String(vendor.email ?? '').trim().toLowerCase();
  if (!email) {
    return NextResponse.json({ error: 'Revisá el email de acceso del vendedor.' }, { status: 400 });
  }
  const actor = auditActor(request, guard.user);

  try {
    const existing = await findVendorAuthUser(auth, email, vendor.authUid);
    if (existing && existing.email?.toLowerCase() !== email) {
      return NextResponse.json({ error: 'La cuenta de acceso tiene otro email. Actualizá el email desde la ficha.' }, { status: 409 });
    }

    if (action === 'reset') {
      if (!vendor.active || !existing || existing.disabled) {
        return NextResponse.json({ error: 'El vendedor necesita un acceso activo para recibir el enlace.' }, { status: 409 });
      }
      const inviteSent = await sendAccountPasswordLink(auth, email, 'reset');
      await recordAuditEvent(db, actor, {
        module: 'users', action: 'permissions', recordId: vendorId, label: email,
        after: { action: 'Solicitud de restablecimiento de contraseña', emailSent: inviteSent },
      }).catch((error) => console.error('[vendedores] No se pudo registrar el envío del enlace', error));
      return NextResponse.json({ ok: true, inviteSent });
    }

    if (action === 'create') {
      const user = existing ?? await createVendorAuthUser(auth, { email, name: vendor.name });
      if (existing?.disabled && !isReservedSuperAdmin(existing)) await auth.updateUser(user.uid, { disabled: false });
      const batch = db.batch();
      batch.update(ref, { authUid: user.uid, active: true, updatedAt: Timestamp.now() });
      appendAuditEvent(db, batch, actor, {
        module: 'users', action: 'permissions', recordId: vendorId, label: email,
        before: { active: vendor.active }, after: { active: true, action: 'Alta de acceso' },
      });
      await batch.commit();
      const inviteSent = await sendAccountPasswordLink(auth, email, 'create');
      return NextResponse.json({ ok: true, authUid: user.uid, inviteSent });
    }

    const enable = action === 'enable';
    if (enable && existing?.disabled && !isReservedSuperAdmin(existing)) await auth.updateUser(existing.uid, { disabled: false });
    const batch = db.batch();
    batch.update(ref, { active: enable, updatedAt: Timestamp.now() });
    appendAuditEvent(db, batch, actor, {
      module: 'users', action: 'permissions', recordId: vendorId, label: email,
      before: { active: vendor.active }, after: { active: enable },
    });
    await batch.commit();
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}
