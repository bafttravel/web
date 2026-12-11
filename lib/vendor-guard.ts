import { NextResponse } from 'next/server';
import { AccessError, findVendorProfile, verifyAccount } from '@/lib/auth/access-server';

export type VendorContext = {
  db: FirebaseFirestore.Firestore;
  vendorId: string;
  vendor: Record<string, any>;
  email: string;
  uid: string;
  allowedPackages: string[] | null;
};

/** Verifica el token del vendedor y devuelve su documento (solo vendedores activos). */
export async function guardVendor(request: Request): Promise<VendorContext | NextResponse> {
  try {
    const { db, account } = await verifyAccount(request);
    const doc = await findVendorProfile(db, account);
    if (!doc) throw new AccessError('No estás registrado como vendedor.', 403);
    const vendor = doc.data();
    if (!vendor.active) throw new AccessError('Tu cuenta de vendedor está deshabilitada.', 403);
    const allowed = vendor.allowedPackages ?? vendor.allowedExperiences;
    return {
      db, vendorId: doc.id, vendor, uid: account.uid,
      email: String(vendor.email ?? account.email ?? ''),
      allowedPackages: Array.isArray(allowed) && allowed.length > 0 ? allowed.map(String) : null,
    };
  } catch (error) {
    if (error instanceof AccessError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('[roles] No se pudo verificar el acceso de vendedor', error);
    return NextResponse.json({ error: 'No se pudo verificar el acceso.' }, { status: 500 });
  }
}

/** Convierte Timestamps/Date de Firestore a ISO para poder serializar a JSON. */
export function toJson<T = any>(value: any): T {
  if (value === null || value === undefined) return value;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString() as any;
  if (Array.isArray(value)) return value.map(toJson) as any;
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toJson(v)])) as any;
  }
  return value;
}
