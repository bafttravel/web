import { NextResponse } from 'next/server';
import { guardAdmin } from '@/lib/vendor-admin';
import { readAll } from '@/lib/operations/server';
import { normalizePackageAddons } from '@/lib/packages/package-addons';
import { auditActor } from '@/lib/admin/audit-server';
import { saveGlobalSchema, saveGlobalService } from '@/lib/admin/global-addons-server';
import { processCommercialChanges } from '@/lib/operations/commercial-sync-after';
import { globalAddonSchema } from '@/lib/operations/global-addons';
import type { PackageOperations } from '@/lib/operations/types';

export const maxDuration = 60;
export async function GET(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const [providers, excursions, packages, globals] = await Promise.all([
    readAll(guard.db.collection('counterparties').where('kind', '==', 'provider').select('name', 'active')),
    readAll(guard.db.collection('packageOperations').select('addonProviders', 'providers', 'addonLinks', 'exclusiveAddonIds')),
    readAll(guard.db.collection('paquetes').select('titulo', 'addons', 'moneda')),
    readAll(guard.db.collection('globalAddons')),
  ]);
  const entries = packages.flatMap(pkg => normalizePackageAddons(pkg.addons).filter(item => item.title && item.price > 0)
    .map(({ id, title, price, scope, enabled, globalInactive, exclusive }) => ({
    packageId: pkg.id, packageTitle: String(pkg.titulo || 'Sin título'), currency: String(pkg.moneda || 'ARS').toUpperCase(),
    addon: { id, title, price, scope: scope ?? 'per_person', enabled: enabled && !globalInactive, exclusive },
  }))).sort((a, b) => a.packageTitle.localeCompare(b.packageTitle, 'es') || a.addon.title.localeCompare(b.addon.title, 'es'));
  const sources = new Set(entries.map(entry => entry.packageId));
  return NextResponse.json({
    globals: globals.map(row => ({ ...globalAddonSchema.parse(row), id: row.id, version: row.version, uses: row.uses ?? 0 })),
    entries, providers, excursions: excursions.filter(row => sources.has(row.id) || Array.isArray(row.addonProviders)).map(row => ({
      id: row.id, addonProviders: row.addonProviders, addonLinks: row.addonLinks, exclusiveAddonIds: row.exclusiveAddonIds,
      providerIds: ((row.providers ?? []) as PackageOperations['providers']).map(p => p.providerId),
    })),
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function POST(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const parsed = saveGlobalSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Revisá el nombre, el precio y los porcentajes de los proveedores.' }, { status: 400 });
  try {
    const service = await saveGlobalService(guard.db, auditActor(request, guard.user), parsed.data);
    if (parsed.data.convert || parsed.data.id) processCommercialChanges(guard.db);
    return NextResponse.json({ service });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'No se pudo guardar el servicio.' }, { status: 409 });
  }
}
