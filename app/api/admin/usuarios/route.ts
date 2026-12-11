import { NextResponse } from 'next/server';
import type { Auth, UserRecord } from 'firebase-admin/auth';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { appendAuditEvent, auditActor } from '@/lib/admin/audit-server';
import { guardAdmin } from '@/lib/vendor-admin';
import {
  AccessError, accessRolesCollection, adminMembership, findVendorProfile, hasAdminClaim, isAbsoluteAdmin, isReservedSuperAdmin, isSuperAdmin, withRoleLock,
} from '@/lib/auth/access-server';
import type { EditableAccount } from '@/lib/auth/access';

export const runtime = 'nodejs';
export const maxDuration = 60;
const headers = { 'Cache-Control': 'private, no-store' };
const uid = z.string().min(1).max(128).regex(/^[^/]+$/);
const update = z.object({ uid, admin: z.boolean(), vendor: z.boolean() });

async function accountRow(db: Firestore, account: UserRecord): Promise<EditableAccount> {
  const [admin, vendor] = await Promise.all([isAbsoluteAdmin(db, account), findVendorProfile(db, account)]);
  return {
    uid: account.uid, name: account.displayName || vendor?.get('name') || '',
    email: account.email ?? '', disabled: account.disabled, admin,
    superAdmin: await isSuperAdmin(db, account, admin),
    protectedAdmin: isReservedSuperAdmin(account),
    vendor: !account.disabled && vendor?.get('active') === true, vendorId: vendor?.id ?? null,
  };
}

function failure(error: unknown) {
  if (error instanceof AccessError) return NextResponse.json({ error: error.message }, { status: error.status, headers });
  if ((error as { code?: string })?.code === 'auth/user-not-found') {
    return NextResponse.json({ error: 'La cuenta no existe.' }, { status: 404, headers });
  }
  console.error('[roles] No se pudo gestionar el acceso', error);
  return NextResponse.json({ error: 'No se pudieron gestionar los accesos.' }, { status: 500, headers });
}

export async function GET(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const { auth, db } = guard;
  const params = new URL(request.url).searchParams;
  const selected = params.get('uid');
  try {
    if (selected !== null) {
      if (!uid.safeParse(selected).success) throw new AccessError('Cuenta inválida.', 400);
      return NextResponse.json({ accounts: [await accountRow(db, await auth.getUser(selected))], next: null }, { headers });
    }
    const page = await auth.listUsers(40, params.get('cursor') || undefined);
    const accounts = await Promise.all(page.users.filter((account) => account.email).map((account) => accountRow(db, account)));
    return NextResponse.json({ accounts, next: page.pageToken ?? null }, { headers });
  } catch (error) {
    return failure(error);
  }
}

async function hasAnotherAdmin(auth: Auth, db: Firestore, targetUid: string) {
  const active = await db.collection(accessRolesCollection).where('active', '==', true).get();
  const candidates = active.docs.flatMap((doc) => {
    const id = doc.get('uid');
    return typeof id === 'string' && id !== targetUid && doc.id === `admin-${id}` ? [id] : [];
  });
  for (let start = 0; start < candidates.length; start += 100) {
    const { users } = await auth.getUsers(candidates.slice(start, start + 100).map((uid) => ({ uid })));
    if (users.some(hasAdminClaim)) return true;
  }
  return false;
}

export async function PATCH(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const parsed = update.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return failure(new AccessError('Revisá los permisos solicitados.', 400));
  const requested = parsed.data;
  const { db, auth } = guard;
  const actor = auditActor(request, guard.user);
  const actorUid = guard.user.uid;
  if (!actorUid) return failure(new AccessError('Sesión inválida.', 401));

  try {
    const account = await withRoleLock(db, async () => {
      if (!await isAbsoluteAdmin(db, await auth.getUser(actorUid))) throw new AccessError('Acceso denegado.', 403);
      const target = await auth.getUser(requested.uid);
      const membership = adminMembership(db, target.uid);
      const [before, profile] = await Promise.all([membership.get(), findVendorProfile(db, target)]);
      const hadAdmin = target.customClaims?.baftAdmin === true && before.get('active') === true;
      if (isReservedSuperAdmin(target) && hadAdmin !== requested.admin) {
        throw new AccessError('El acceso administrativo de la cuenta Superadministradora se gestiona fuera del panel.', 409);
      }
      const hadVendor = profile?.get('active') === true;
      const bindVendor = requested.vendor && profile && !profile.get('authUid');
      if ((requested.admin || requested.vendor) && target.disabled) {
        throw new AccessError('Habilitá la cuenta antes de otorgarle accesos.', 409);
      }
      if (requested.vendor && !profile) throw new AccessError('Creá una ficha vinculada en Vendedores para otorgar este acceso.', 409);
      if (requested.admin && !hadAdmin && profile?.get('mustChangePassword') === true) {
        throw new AccessError('El vendedor debe reemplazar su contraseña temporal antes de recibir acceso administrativo.', 409);
      }
      if (hadAdmin && !requested.admin && !await hasAnotherAdmin(auth, db, target.uid)) {
        throw new AccessError('Debe quedar al menos un administrador absoluto activo.', 409);
      }
      if (hadAdmin === requested.admin && hadVendor === requested.vendor && !bindVendor) return accountRow(db, target);

      // A grant needs both the Firebase claim and the permission document.
      // A revocation disables the document first, even for clients with an older token.
      const addingClaim = requested.admin && !hasAdminClaim(target);
      if (addingClaim) await auth.setCustomUserClaims(target.uid, { ...target.customClaims, baftAdmin: true });
      const batch = db.batch();
      if (hadAdmin !== requested.admin) batch.set(membership, { uid: target.uid, active: requested.admin });
      if (profile && (hadVendor !== requested.vendor || bindVendor)) batch.update(profile.ref, {
        active: requested.vendor, authUid: target.uid, updatedAt: FieldValue.serverTimestamp(),
      }, { lastUpdateTime: profile.updateTime });
      appendAuditEvent(db, batch, actor, {
        module: 'users', action: 'permissions', recordId: target.uid, label: target.email || target.uid,
        before: { administradorAbsoluto: hadAdmin, vendedor: hadVendor },
        after: { administradorAbsoluto: requested.admin, vendedor: requested.vendor, ...(bindVendor ? { cuentaVinculada: target.uid } : {}) },
      });
      try {
        await batch.commit();
      } catch (error) {
        if (addingClaim) {
          const committed = await membership.get().then((doc) => doc.get('active') === true).catch(() => false);
          if (!committed) await auth.setCustomUserClaims(target.uid, target.customClaims ?? null);
        }
        throw error;
      }
      if (hadAdmin && !requested.admin) {
        await auth.setCustomUserClaims(target.uid, { ...target.customClaims, baftAdmin: false })
          .catch((error) => console.error('[roles] Permiso revocado; no se pudo retirar el atributo de Firebase', error));
      }
      return accountRow(db, await auth.getUser(target.uid));
    });
    return NextResponse.json({ account }, { headers });
  } catch (error) {
    return failure(error);
  }
}
