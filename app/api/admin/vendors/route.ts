import { NextResponse } from 'next/server';
import { appendAuditEvent, auditActor } from '@/lib/admin/audit-server';
import { z } from 'zod';
import { Timestamp } from 'firebase-admin/firestore';
import type { UpdateRequest } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import { serializeFirestoreData } from '@/lib/utils/serialize';
import { ADMIN_EMAIL } from '@/lib/constants';
import { isReservedSuperAdmin, isSuperAdminEmail } from '@/lib/auth/access-server';
import {
  REFERRAL_LINKS_COLLECTION,
  RESERVATIONS_COLLECTION,
  VENDORS_COLLECTION,
  adminEmails,
  errorMessage,
  guardAdmin,
  createVendorAuthUser,
  findVendorAuthUser,
  sendAccountPasswordLink,
} from '@/lib/vendor-admin';

export const runtime = 'nodejs';

const vendorFields = z.object({
  name: z.string().trim().min(1, 'Ingresá el nombre'),
  email: z.string().trim().toLowerCase().email('Email inválido'),
  dni: z.string().optional(),
  active: z.boolean().default(true),
  bonusPercent: z.number().finite().min(0).max(100).multipleOf(0.01).optional(),
  defaultCommission: z.object({
    type: z.enum(['percent', 'fixed']),
    value: z.number().finite().min(0),
    currency: z.enum(['ars', 'brl', 'usd', 'eur']),
  }),
});

const updateSchema = vendorFields.extend({ vendorId: z.string().min(1) });
const deleteSchema = z.object({ vendorId: z.string().min(1) });

function fail(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

function zodMessage(error: z.ZodError) {
  return error.errors.map((e) => e.message).join(', ');
}

function vendorsByEmail(db: Firestore, email: string) {
  return db.collection(VENDORS_COLLECTION).where('email', '==', email);
}

/**
 * Lectura para los selectores del admin (sin índices ni reglas de Firestore):
 * - GET /api/admin/vendors                -> { vendors } (activos + el indicado en ?include=<id>)
 * - GET /api/admin/vendors?vendorId=<id>  -> { links } del vendedor
 */
export async function GET(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const { db } = guard;
  const url = new URL(request.url);
  const vendorId = url.searchParams.get('vendorId')?.trim();

  try {
    if (vendorId) {
      const snap = await db.collection(REFERRAL_LINKS_COLLECTION).where('vendorId', '==', vendorId).get();
      const pkgIds = Array.from(new Set(snap.docs.map((d) => String((d.data() as any).experienceId ?? '')).filter(Boolean)));
      const titles = new Map<string, string>();
      await Promise.all(
        pkgIds.map(async (id) => {
          const p = await db.collection('paquetes').doc(id).get();
          if (p.exists) titles.set(id, String((p.data() as any).titulo ?? (p.data() as any).title ?? ''));
        })
      );
      const links = snap.docs
        .map((d) => {
          const data = d.data() as any;
          const experienceId = data.experienceId ? String(data.experienceId) : null;
          return {
            id: d.id,
            code: String(data.code ?? ''),
            active: Boolean(data.active),
            vendorId,
            experienceId,
            packageId: data.packageId ? String(data.packageId) : experienceId,
            experienceName: experienceId ? titles.get(experienceId) ?? '' : 'Todas',
          };
        })
        .filter((l) => l.active && l.code)
        .sort((a, b) => a.code.localeCompare(b.code));
      return NextResponse.json({ ok: true, links });
    }

    const include = url.searchParams.get('include')?.trim();
    const snap = await db.collection(VENDORS_COLLECTION).get();
    if (url.searchParams.get('view') === 'directory') {
      const vendors = snap.docs.map((doc) => ({ ...doc.data(), id: doc.id }));
      return NextResponse.json(serializeFirestoreData({ ok: true, vendors }),
        { headers: { 'Cache-Control': 'private, no-store' } });
    }
    const vendors = snap.docs
      .map((d) => {
        const v = d.data() as any;
        const allowed = v.allowedPackages ?? v.allowedExperiences;
        return {
          id: d.id,
          name: String(v.name ?? ''),
           email: String(v.email ?? ''),
           dni: String(v.dni ?? v.normalizedDni ?? ''),
          active: Boolean(v.active),
          defaultCommission: v.defaultCommission,
          bonusPercent: Number(v.bonusPercent ?? 0),
          allowedPackages: Array.isArray(allowed) ? allowed.map(String) : null,
        };
      })
      .filter((v) => v.active || v.id === include)
      .sort((a, b) => a.name.localeCompare(b.name, 'es'));
    return NextResponse.json({ ok: true, vendors });
  } catch (error) {
    return fail(errorMessage(error), 500);
  }
}

/** Alta de la ficha y envío del enlace para elegir una contraseña. */
export async function POST(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const { auth, db } = guard;

  const parsed = vendorFields.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(zodMessage(parsed.error), 400);
  const data = parsed.data;

  try {
    const sameEmail = vendorsByEmail(db, data.email);
    if (!(await sameEmail.get()).empty) return fail('Ya existe un vendedor con ese email.', 409);

    const existing = await findVendorAuthUser(auth, data.email);
    if (!existing && (data.email === ADMIN_EMAIL || adminEmails().includes(data.email))) {
      return fail('La cuenta de administración todavía no existe en Firebase.', 400);
    }
    const user = existing ?? await createVendorAuthUser(auth, data);

    const now = Timestamp.now();
    const ref = db.collection(VENDORS_COLLECTION).doc();
    const profile = {
      name: data.name,
      email: data.email,
      dni: data.dni ?? '',
      active: data.active,
      authUid: user.uid,
      mustChangePassword: false,
      bonusPercent: data.bonusPercent ?? 0,
      defaultCommission: data.defaultCommission,
      createdAt: now,
      updatedAt: now,
    };
    const created = await db.runTransaction(async (tx) => {
      if (!(await tx.get(sameEmail)).empty) return false;
      tx.create(ref, profile);
      appendAuditEvent(db, tx, auditActor(request, guard.user), {
        module: 'vendors', action: 'create', recordId: ref.id, label: data.name, after: profile,
      });
      return true;
    });
    if (!created) return fail('Ya existe un vendedor con ese email.', 409);

    let inviteSent = false;
    try {
      if (existing?.disabled && data.active && !isReservedSuperAdmin(existing)) {
        await auth.updateUser(user.uid, { disabled: false });
      }
      if (data.active) inviteSent = await sendAccountPasswordLink(auth, data.email, 'create');
    } catch (error) {
      console.error('[vendedores] No se pudo preparar el acceso', error);
    }
    return NextResponse.json({
      ok: true,
      inviteSent,
      vendor: {
        id: ref.id,
        name: data.name,
        email: data.email,
        dni: profile.dni,
        active: data.active,
        authUid: user.uid,
        mustChangePassword: false,
        bonusPercent: profile.bonusPercent,
        defaultCommission: data.defaultCommission,
      },
    });
  } catch (error) {
    const status = (error as { code?: string })?.code === 'auth/email-already-exists' ? 409 : 500;
    return fail(errorMessage(error), status);
  }
}

/** Edición de perfil, incluida la sincronización de email, nombre y estado con Auth. */
export async function PATCH(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const { auth, db } = guard;

  const parsed = updateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(zodMessage(parsed.error), 400);
  const data = parsed.data;

  const ref = db.collection(VENDORS_COLLECTION).doc(data.vendorId);
  const snap = await ref.get();
  if (!snap.exists) return fail('Vendedor no encontrado.', 404);
  const current = snap.data() as any;

  let authUid = String(current.authUid ?? '').trim() || null;
  let revert: (() => Promise<unknown>) | null = null;
  try {
    const previousEmail = String(current.email ?? '').toLowerCase();
    const emailChanged = previousEmail !== data.email;
    if (emailChanged) {
      if (isSuperAdminEmail(previousEmail) || isSuperAdminEmail(data.email)) {
        return fail('El correo de la cuenta Superadministradora no se modifica desde Vendedores.', 409);
      }
      if (data.email === ADMIN_EMAIL || adminEmails().includes(data.email)) return fail('Ese email está reservado para la cuenta inicial.', 400);
      const matching = await vendorsByEmail(db, data.email).get();
      if (matching.docs.some(({ id }) => id !== data.vendorId)) return fail('Ya existe un vendedor con ese email.', 409);
    }
    if (emailChanged || current.name !== data.name || current.active !== data.active) {
      const user = await findVendorAuthUser(auth, previousEmail, authUid ?? undefined);
      if (user) {
        authUid = user.uid;
        const protectedAccount = isReservedSuperAdmin(user);
        if (emailChanged && protectedAccount) {
          return fail('El correo de la cuenta Superadministradora no se modifica desde Vendedores.', 409);
        }
        const update: UpdateRequest = {};
        if (emailChanged) {
          update.email = data.email;
          update.emailVerified = false;
        }
        if (current.name !== data.name) update.displayName = data.name;
        if (current.active !== data.active && data.active && user.disabled && !protectedAccount) update.disabled = false;
        if (Object.keys(update).length) {
          await auth.updateUser(user.uid, update);
          revert = () => auth.updateUser(user.uid, {
            ...(update.email ? { email: user.email ?? previousEmail, emailVerified: user.emailVerified } : {}),
            ...(update.displayName !== undefined ? { displayName: user.displayName ?? null } : {}),
            ...(update.disabled !== undefined ? { disabled: user.disabled } : {}),
          });
        }
      } else {
        authUid = null;
      }
    }

    const profile = {
      name: data.name,
      email: data.email,
      ...(data.dni !== undefined ? { dni: data.dni, normalizedDni: null } : {}),
      active: data.active,
      authUid,
      ...(data.bonusPercent !== undefined && { bonusPercent: data.bonusPercent }),
      defaultCommission: data.defaultCommission,
      updatedAt: Timestamp.now(),
    };
    const batch = db.batch();
    batch.update(ref, profile);
    appendAuditEvent(db, batch, auditActor(request, guard.user), {
      module: 'vendors', action: 'update', recordId: ref.id, label: data.name, before: current, after: { ...current, ...profile },
    });
    await batch.commit();

    return NextResponse.json({
      ok: true,
      vendor: {
        id: data.vendorId,
        ...current,
        name: data.name,
        email: data.email,
        dni: data.dni ?? String(current.dni ?? current.normalizedDni ?? ''),
        normalizedDni: data.dni === undefined ? current.normalizedDni ?? null : null,
        active: data.active,
        authUid,
        bonusPercent: data.bonusPercent ?? current.bonusPercent ?? 0,
        defaultCommission: data.defaultCommission,
        createdAt: undefined,
        updatedAt: undefined,
      },
    });
  } catch (error) {
    if (revert) await Promise.resolve(revert()).catch(() => null);
    const status = (error as { code?: string })?.code === 'auth/email-already-exists' ? 409 : 500;
    return fail(errorMessage(error), status);
  }
}

/** Baja de la ficha y sus enlaces. La cuenta de acceso y las ventas históricas se conservan. */
export async function DELETE(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const { db } = guard;

  const parsed = deleteSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail('Datos inválidos', 400);
  const { vendorId } = parsed.data;

  const ref = db.collection(VENDORS_COLLECTION).doc(vendorId);
  const snap = await ref.get();
  if (!snap.exists) return NextResponse.json({ ok: true, alreadyDeleted: true });
  const vendor = snap.data() as any;

  try {
    const links = await db.collection(REFERRAL_LINKS_COLLECTION).where('vendorId', '==', vendorId).get();
    for (let i = 0; i < links.docs.length; i += 400) {
      const batch = db.batch();
      links.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }

    const sales = await db
      .collection(RESERVATIONS_COLLECTION)
      .where('referredBy.vendorId', '==', vendorId)
      .count()
      .get()
      .then((s) => s.data().count)
      .catch(() => 0);

    const batch = db.batch();
    batch.delete(ref);
    appendAuditEvent(db, batch, auditActor(request, guard.user), {
      module: 'vendors', action: 'delete', recordId: ref.id, label: vendor.name || vendorId, before: vendor,
    });
    await batch.commit();
    return NextResponse.json({ ok: true, deletedLinks: links.size, keptReservations: sales });
  } catch (error) {
    return fail(errorMessage(error), 500);
  }
}
