import { NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import { guardAdmin } from '@/lib/vendor-admin';
import { readAll } from '@/lib/operations/server';
import { normalizePackageAddons } from '@/lib/packages/package-addons';
import { auditActor } from '@/lib/admin/audit-server';
import { saveGlobalSchema, saveGlobalService, saveLocalSchema, saveLocalService } from '@/lib/admin/global-addons-server';
import { changeAddons, lifecycleSchema, trashItems } from '@/lib/admin/addon-lifecycle';
import { processCommercialChanges } from '@/lib/operations/commercial-sync-after';
import { globalAddonSchema, globalCatalog, globalSourceId, type DeletedGlobal } from '@/lib/operations/global-addons';
import { addonHistory } from '@/lib/operations/addon-history';
import type { PackageOperations } from '@/lib/operations/types';

export const maxDuration = 60;
export async function GET(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  if (new URL(request.url).searchParams.get('history') === '1') {
    const [sales, configs] = await Promise.all([
      readAll(guard.db.collection('reservas').select('packageId', 'experienceId', 'packageTitle', 'experienceTitle',
        'selectedExtras', 'operations.addonProviders', 'currency', 'people', 'date')),
      readAll(guard.db.collection('packageOperations').select('addonLinks', 'addonProviders', 'archivedAddons')),
    ]);
    return NextResponse.json(addonHistory(sales, new Map(configs.map(row => [row.id, row as Partial<PackageOperations>]))),
      { headers: { 'Cache-Control': 'private, no-store' } });
  }
  const [providers, excursions, packages, globals] = await Promise.all([
    readAll(guard.db.collection('counterparties').where('kind', '==', 'provider').select('name', 'active')),
    readAll(guard.db.collection('packageOperations').select('addonProviders', 'providers', 'addonLinks', 'exclusiveAddonIds', 'availableAddonIds', 'archivedAddons')),
    readAll(guard.db.collection('paquetes').select('titulo', 'addons', 'moneda', 'visible')),
    readAll(guard.db.collection('globalAddons')),
  ]);
  const entries = packages.flatMap(pkg => normalizePackageAddons(pkg.addons).map(item => ({
    packageId: pkg.id, packageTitle: String(pkg.titulo || 'Sin título'), currency: String(pkg.moneda || 'ARS').toUpperCase(),
    addon: { ...item, scope: item.scope ?? 'per_person' },
  }))).sort((a, b) => a.packageTitle.localeCompare(b.packageTitle, 'es') || a.addon.title.localeCompare(b.addon.title, 'es'));
  const sources = new Set(entries.map(entry => entry.packageId));
  const services = globals as unknown as DeletedGlobal[];
  const configs = excursions as Array<Partial<PackageOperations> & { id: string }>;
  return NextResponse.json({
    packages: packages.map(pkg => ({ id: pkg.id, title: String(pkg.titulo || 'Sin título'),
      currency: String(pkg.moneda || 'ARS').toUpperCase(), count: Array.isArray(pkg.addons) ? pkg.addons.length : 0, visible: pkg.visible === true })),
    globals: services.filter(row => !row.deletion).map(row => ({ ...globalAddonSchema.parse(row), id: row.id, version: row.version, uses: row.uses ?? 0 })),
    trash: trashItems(services, configs, new Map(packages.map(pkg => [pkg.id, String(pkg.titulo || 'Sin título')]))),
    entries, providers, excursions: [...configs.filter(row => sources.has(row.id) || Array.isArray(row.addonProviders)).map(row => ({
      id: row.id, addonProviders: row.addonProviders, addonLinks: row.addonLinks, exclusiveAddonIds: row.exclusiveAddonIds,
      availableAddonIds: row.availableAddonIds, archivedAddons: row.archivedAddons?.flatMap(t =>
        t.link ? [{ link: { addonId: t.link.addonId, globalId: t.link.globalId } }] : []),
      providers: row.providers, providerIds: ((row.providers ?? []) as PackageOperations['providers']).map(p => p.providerId),
    })), ...services.filter(row => row.deletion).map(row => ({
      id: globalSourceId(row.id), addonProviders: globalCatalog(row).addonProviders,
    }))],
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function PATCH(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const parsed = lifecycleSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Revisá la acción y los adicionales seleccionados (hasta 150 por vez).' }, { status: 400 });
  try {
    await changeAddons(guard.db, auditActor(request, guard.user), parsed.data);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'No se pudo actualizar el catálogo.' }, { status: 409 });
  }
  try {
    revalidatePath('/excursion/[slug]', 'page');
    revalidatePath('/excursiones');
  } catch (error) {
    console.error('[adicionales] Actualización de la web pendiente', error);
    return NextResponse.json({ ok: true, warning: 'Cambios guardados. Quedó pendiente actualizar la web.' });
  }
  return NextResponse.json({ ok: true });
}

export async function POST(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const body = await request.json().catch(() => null);
  const parsed = (body?.local ? saveLocalSchema : saveGlobalSchema).safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: 'Revisá el nombre, el precio, los proveedores y las excepciones de las excursiones.' }, { status: 400 });
  let service;
  try {
    const actor = auditActor(request, guard.user);
    service = 'local' in parsed.data ? await saveLocalService(guard.db, actor, parsed.data) :
      await saveGlobalService(guard.db, actor, parsed.data);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'No se pudo guardar el servicio.' }, { status: 409 });
  }
  // The transaction is committed. A cache failure must not prompt a second creation.
  try {
    if ('local' in parsed.data || parsed.data.convert || parsed.data.id || parsed.data.assignments?.some(t => t.adopt))
      processCommercialChanges(guard.db);
    if ('local' in parsed.data || parsed.data.convert || parsed.data.id || parsed.data.assignments?.length) {
      revalidatePath('/excursion/[slug]', 'page');
      revalidatePath('/excursiones');
    }
  } catch (error) {
    console.error('[adicionales] Actualización posterior al guardado pendiente', error);
    return NextResponse.json({ service, warning: 'Adicional guardado. Quedó pendiente actualizar la web o los saldos.' });
  }
  return NextResponse.json({ service });
}
