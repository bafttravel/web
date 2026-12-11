import { NextResponse } from 'next/server';
import { Timestamp } from 'firebase-admin/firestore';
import { z } from 'zod';
import { guardAdmin } from '@/lib/vendor-admin';
import { appendAuditEvent, auditActor } from '@/lib/admin/audit-server';
import { accessRolesCollection } from '@/lib/auth/access-server';
import { normalizeDni } from '@/lib/auth/password-recovery';

export const runtime = 'nodejs';

const schema = z.object({
  dni: z.string().min(7).max(16),
});

function buildPayload(existing: any, input: { email: string; authUid: string; dni: string }) {
  return {
    ...existing,
    email: input.email,
    authUid: input.authUid,
    dni: input.dni,
    normalizedDni: normalizeDni(input.dni),
    updatedAt: Timestamp.now(),
  };
}

export async function GET(request: Request) {
  const guard = await guardAdmin(request); if (guard instanceof NextResponse) return guard;
  try {
    const adminUser = guard.user;
    const uid = adminUser.uid ?? adminUser.localId!;
    const own = await guard.db.collection('adminProfiles').doc(uid).get();
    const bootstrap = own.exists ? null : await guard.db.collection(accessRolesCollection).doc('bootstrap').get();
    const legacy = bootstrap?.get('uid') === uid ? await guard.db.collection('config').doc('adminAuth').get() : null;
    const data = own.data() ?? legacy?.data();

    return NextResponse.json({
      ok: true,
      email: String(adminUser.email ?? '').trim().toLowerCase(),
      dni: String(data?.dni ?? '').trim(),
      normalizedDni: String(data?.normalizedDni ?? '').trim(),
      authUid: uid,
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch {
    return NextResponse.json({ error: 'Autenticación inválida' }, { status: 401 });
  }
}

export async function POST(request: Request) {
  const guard = await guardAdmin(request); if (guard instanceof NextResponse) return guard;
  const { db, user: adminUser } = guard;

  const body = await request.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Ingresá un DNI válido.' }, { status: 400 });
  }

  const dni = normalizeDni(parsed.data.dni);
  if (dni.length < 7) {
    return NextResponse.json({ error: 'Ingresá un DNI válido.' }, { status: 400 });
  }

  const ref = db.collection('adminProfiles').doc(adminUser.uid ?? adminUser.localId!);
  await db.runTransaction(async (tx) => {
    const existing = (await tx.get(ref)).data() ?? {};
    const after = {
      ...buildPayload(existing, {
        email: String(adminUser.email ?? '').trim().toLowerCase(),
        authUid: ref.id,
        dni,
      }),
      createdAt: existing?.createdAt ?? Timestamp.now(),
    };
    tx.set(ref, after, { merge: true });
    appendAuditEvent(db, tx, auditActor(request, adminUser), {
      module: 'settings', action: 'permissions', recordId: ref.id, label: 'Perfil de acceso del administrador',
      before: existing, after,
    });
  });

  return NextResponse.json({ ok: true, dni });
}
