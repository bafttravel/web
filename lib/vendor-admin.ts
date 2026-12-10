import { NextResponse } from 'next/server';
import { randomBytes } from 'node:crypto';
import type { Auth } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import { adminAuth, adminDb } from '@/lib/firebaseAdmin';
import { requireAdminToken } from '@/lib/adminAuth';
import { resend, getFromEmail, isResendConfigured } from '@/lib/resend';
import { SITE_NAME, SITE_URL } from '@/lib/constants';
import { siteConfig } from '@/lib/siteConfig';

export const VENDORS_COLLECTION = 'vendors';
export const REFERRAL_LINKS_COLLECTION = 'referralLinks';
export const RESERVATIONS_COLLECTION = 'reservas';

export function adminEmails(): string[] {
  const raw =
    process.env.ADMIN_EMAILS ||
    process.env.ADMIN_EMAIL ||
    process.env.NEXT_PUBLIC_ADMIN_EMAIL ||
    siteConfig.company.adminEmailDefault;
  return raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

type GuardOk = { auth: Auth; db: Firestore; user: { email?: string; localId?: string; uid?: string } };

/** Verifica que Firebase Admin esté configurado y que quien llama sea admin. */
export async function guardAdmin(request: Request): Promise<GuardOk | NextResponse> {
  if (!adminAuth || !adminDb) {
    return NextResponse.json(
      {
        error:
          'Firebase Admin no está configurado. Define FIREBASE_SERVICE_ACCOUNT en .env.local con el JSON del Service Account.',
      },
      { status: 500 }
    );
  }
  try {
    const adminUser = await requireAdminToken(request);
    const email = String(adminUser.email || '').toLowerCase();
    if (!email || !adminEmails().includes(email)) {
      return NextResponse.json({ error: 'No autorizado' }, { status: 403 });
    }
    return { auth: adminAuth, db: adminDb, user: adminUser };
  } catch {
    return NextResponse.json({ error: 'Autenticación inválida' }, { status: 401 });
  }
}

export async function findVendorAuthUser(auth: Auth, email: string, uid?: string) {
  if (uid) {
    try {
      return await auth.getUser(uid);
    } catch (error: unknown) {
      if ((error as { code?: string })?.code !== 'auth/user-not-found') throw error;
    }
  }
  try {
    return await auth.getUserByEmail(email);
  } catch (error: unknown) {
    if ((error as { code?: string })?.code !== 'auth/user-not-found') throw error;
    return null;
  }
}

export function createVendorAuthUser(auth: Auth, vendor: { email: string; name: string; active: boolean }) {
  return auth.createUser({
    email: vendor.email, displayName: vendor.name, disabled: !vendor.active,
    password: `${randomBytes(32).toString('base64url')}aA1!`,
  });
}

export async function sendAccountPasswordLink(auth: Auth, to: string, action: 'create' | 'reset', role: 'admin' | 'vendor' = 'vendor'): Promise<boolean> {
  if (!isResendConfigured() || !resend) return false;
  const portal = role === 'admin' ? 'Panel Admin' : 'Portal de Vendedores';
  const fromName = `${SITE_NAME} • ${portal}`;
  const fromEmail = getFromEmail(false);
  const subject = action === 'create' ? `Tu acceso a ${portal} — ${SITE_NAME}`
    : `Restablecé tu contraseña de ${portal} — ${SITE_NAME}`;
  const instructions = action === 'create'
    ? `Creá una contraseña para entrar a ${portal}.`
    : `Usá este enlace para elegir una nueva contraseña de ${portal}.`;
  try {
    const link = await auth.generatePasswordResetLink(to, {
      url: new URL(role === 'admin' ? '/admin/login' : '/vendedor/login', SITE_URL).toString(),
      handleCodeInApp: false,
    });
    const result = await resend.emails.send({
      from: `${fromName} <${fromEmail}>`, to, subject,
      text: `${instructions}\n\n${link}\n\nEl enlace es temporal y de un solo uso. Si no lo solicitaste, podés ignorar este correo.`,
      replyTo: process.env.SUPPORT_EMAIL || fromEmail,
    });
    if (result.error) console.error('[acceso] No se pudo enviar el enlace de contraseña', result.error.name);
    return Boolean(result.data?.id && !result.error);
  } catch (err) {
    console.error('[acceso] No se pudo generar o enviar el enlace de contraseña', (err as { code?: string })?.code);
    return false;
  }
}

export function errorMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = String((error as { code: unknown }).code);
    if (code === 'auth/email-already-exists') return 'Ya existe un usuario con ese email.';
    if (code === 'auth/invalid-email') return 'Email inválido.';
  }
  return error instanceof Error ? error.message : 'Error';
}
