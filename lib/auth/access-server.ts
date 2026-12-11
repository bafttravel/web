import { randomUUID } from 'node:crypto';
import type { Auth, UserRecord } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import { ADMIN_EMAIL } from '@/lib/constants';
import { adminAuth, adminDb } from '@/lib/firebaseAdmin';
import { appendAuditEvent, auditActor } from '@/lib/admin/audit-server';

export const accessRolesCollection = 'accessRoleControl';
export const vendorsCollection = 'vendors';
export const SUPER_ADMIN_EMAIL = 'tucsdigital@gmail.com';
const invalidSessionCodes = new Set([
  'auth/argument-error', 'auth/invalid-argument', 'auth/invalid-id-token', 'auth/id-token-expired',
  'auth/id-token-revoked', 'auth/user-not-found', 'auth/user-disabled',
]);

export class AccessError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export function hasAdminClaim(account: UserRecord) {
  return !account.disabled && account.customClaims?.baftAdmin === true;
}

export function adminMembership(db: Firestore, uid: string) {
  return db.collection(accessRolesCollection).doc(`admin-${uid}`);
}

export async function isAbsoluteAdmin(db: Firestore, account: UserRecord) {
  return hasAdminClaim(account) && (await adminMembership(db, account.uid).get()).get('active') === true;
}

export function isSuperAdminEmail(email?: string) {
  return email?.trim().toLowerCase() === SUPER_ADMIN_EMAIL;
}

export function isReservedSuperAdmin(account: Pick<UserRecord, 'email' | 'customClaims'>) {
  return isSuperAdminEmail(account.email) || account.customClaims?.baftSuperAdmin === true;
}

function superAdminOwner(db: Firestore) {
  return db.collection(accessRolesCollection).doc('super-admin');
}

export async function isSuperAdmin(db: Firestore, account: UserRecord, admin?: boolean) {
  if (account.customClaims?.baftSuperAdmin !== true || !(admin ?? await isAbsoluteAdmin(db, account))) return false;
  const owner = await superAdminOwner(db).get();
  return owner.get('uid') === account.uid && owner.get('activated') === true;
}

async function bootstrapSuperAdmin(auth: Auth, db: Firestore, account: UserRecord, request: Request) {
  if (account.disabled || !account.emailVerified) return account;
  if (await isSuperAdmin(db, account)) return account;

  return withRoleLock(db, async () => {
    const current = await auth.getUser(account.uid);
    if (current.disabled || !current.emailVerified || !isSuperAdminEmail(current.email)) return current;
    if (await isSuperAdmin(db, current)) return current;
    if ((await findVendorProfile(db, current))?.get('mustChangePassword') === true) return current;

    // Reserve the UID before touching Auth so retries cannot bind a different account.
    const ownerRef = superAdminOwner(db);
    const ownerUid = await db.runTransaction(async (tx) => {
      const owner = await tx.get(ownerRef);
      if (owner.exists) return owner.get('uid');
      tx.create(ownerRef, { uid: current.uid });
      return current.uid;
    });
    if (ownerUid !== current.uid) return current;

    await auth.setCustomUserClaims(current.uid, { ...current.customClaims, baftAdmin: true, baftSuperAdmin: true });
    const batch = db.batch();
    batch.set(adminMembership(db, current.uid), { uid: current.uid, active: true });
    batch.update(ownerRef, { activated: true });
    appendAuditEvent(db, batch, auditActor(request, current, 'system'), {
      module: 'users', action: 'permissions', recordId: current.uid, label: SUPER_ADMIN_EMAIL,
      before: { superadministrador: false }, after: { superadministrador: true },
    });
    await batch.commit();
    return auth.getUser(current.uid);
  });
}

export async function verifyAccount(request: Request) {
  const auth = adminAuth;
  const db = adminDb;
  const header = request.headers.get('authorization') ?? '';
  if (!header.startsWith('Bearer ') || !header.slice(7)) throw new AccessError('Necesitás iniciar sesión.', 401);
  if (!auth || !db) throw new AccessError('La autenticación no está configurada en el servidor.', 503);

  try {
    const decoded = await auth.verifyIdToken(header.slice(7));
    const account = await auth.getUser(decoded.uid);
    const validAfter = Date.parse(account.tokensValidAfterTime ?? '');
    if (account.disabled || (Number.isFinite(validAfter) && decoded.auth_time * 1000 < validAfter)) {
      throw new AccessError('Sesión inválida. Volvé a iniciar sesión.', 401);
    }
    return { auth, db, account, user: { uid: account.uid, localId: account.uid, email: account.email, authTime: decoded.auth_time } };
  } catch (error) {
    if (error instanceof AccessError) throw error;
    if (invalidSessionCodes.has((error as { code?: string } | null)?.code ?? '')) {
      throw new AccessError('Sesión inválida. Volvé a iniciar sesión.', 401);
    }
    console.error('[sesión] Firebase no pudo comprobar la sesión', (error as { code?: string } | null)?.code);
    throw new AccessError('No se pudo comprobar la sesión. Intentá nuevamente.', 503);
  }
}

export async function bootstrapAdmin(auth: Auth, db: Firestore, account: UserRecord, request: Request) {
  if (isSuperAdminEmail(account.email)) {
    return bootstrapSuperAdmin(auth, db, account, request);
  }
  if (account.disabled || account.customClaims?.baftAdmin === false ||
      account.email?.toLowerCase() !== ADMIN_EMAIL) return account;
  if ((await adminMembership(db, account.uid).get()).exists) return account;

  return withRoleLock(db, async () => {
    const current = await auth.getUser(account.uid);
    if (current.disabled || current.customClaims?.baftAdmin === false ||
      current.email?.toLowerCase() !== ADMIN_EMAIL) return current;
    const membership = adminMembership(db, current.uid);
    if ((await membership.get()).exists) return current;
    const ref = db.collection(accessRolesCollection).doc('bootstrap');
    const owner = await db.runTransaction(async (tx) => {
      const marker = await tx.get(ref);
      if (marker.exists) return marker.get('uid');
      const legacyUid = (await tx.get(db.collection('config').doc('adminAuth'))).get('authUid');
      if (typeof legacyUid === 'string' && legacyUid && legacyUid !== current.uid) return legacyUid;
      tx.create(ref, { uid: current.uid });
      return current.uid;
    });
    if (owner !== current.uid) return current;
    await auth.setCustomUserClaims(current.uid, { ...current.customClaims, baftAdmin: true });
    await membership.create({ uid: current.uid, active: true });
    return auth.getUser(current.uid);
  });
}

export async function withRoleLock<T>(db: Firestore, change: () => Promise<T>): Promise<T> {
  const lock = db.collection(accessRolesCollection).doc('write-lock');
  const owner = randomUUID();
  await db.runTransaction(async (tx) => {
    const existing = (await tx.get(lock)).data();
    const now = Date.now();
    if (existing && Number(existing.expiresAt) > now) {
      throw new AccessError('Hay otro cambio de acceso en curso. Intentá nuevamente.', 409);
    }
    tx.set(lock, { owner, expiresAt: now + 120_000 });
  });
  try {
    return await change();
  } finally {
    await db.runTransaction(async (tx) => {
      if ((await tx.get(lock)).get('owner') === owner) tx.delete(lock);
    }).catch((error) => console.error('[roles] No se pudo liberar la edición de permisos', error));
  }
}

export async function findVendorProfile(db: Firestore, account: Pick<UserRecord, 'uid' | 'email' | 'emailVerified'>) {
  const vendors = db.collection(vendorsCollection);
  const linked = (await vendors.where('authUid', '==', account.uid).limit(2).get()).docs;
  if (linked.length) return linked.length === 1 ? linked[0] : null;
  const email = account.email?.trim().toLowerCase();
  if (!email || !account.emailVerified) return null;
  const matches = (await vendors.where('email', '==', email).limit(2).get()).docs;
  return matches.length === 1 && !matches[0].get('authUid') ? matches[0] : null;
}
