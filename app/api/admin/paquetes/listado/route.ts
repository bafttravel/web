import { NextResponse } from 'next/server';
import { guardAdmin } from '@/lib/vendor-admin';
import { normalizePackageTypes } from '@/lib/packages/package-types';
import { packageCategoryResolver } from '@/lib/packages/category-utils';
import type { Categoria, Paquete } from '@/types';

export async function GET(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const metadata = new URL(request.url).searchParams.has('metadata');
  const fields = ['tipo', 'tipos', 'destacado'];
  if (!metadata) fields.push('titulo', 'destino', 'descripcion', 'slug', 'orden', 'precio', 'visible', 'categoriaId', 'categoriaIds', 'eventoLugar');
  const [snapshot, categories] = await Promise.all([
    guard.db.collection('paquetes').select(...fields).get(),
    metadata ? null : guard.db.collection('categorias').where('activa', '==', true).select('nombre', 'slug').get(),
  ]);
  const catalog = categories?.docs.map(doc => ({ ...doc.data(), id: doc.id } as Categoria)) ?? [];
  const resolve = packageCategoryResolver(catalog);
  const names = new Map(catalog.map(category => [category.id, category.nombre?.trim()]));
  const types = new Set<string>();
  const featured: string[] = [];
  const rows = [];
  for (const doc of snapshot.docs) {
    const { tipos, ...item } = doc.data();
    for (const type of normalizePackageTypes(Array.isArray(tipos) && tipos.length ? tipos : [item.tipo])) types.add(type);
    if (item.destacado === true) featured.push(doc.id);
    if (!metadata && item.orden !== undefined) {
      const { titulo, descripcion, slug, tipo, orden, precio, visible, destacado } = item;
      const destino = names.get(resolve(item as Paquete)[0]) || item.destino;
      rows.push({ id: doc.id, titulo, descripcion, slug, tipo, orden, precio, visible, destacado, destino });
    }
  }
  return NextResponse.json({ rows, featured, types: [...types] }, { headers: { 'Cache-Control': 'private, no-store' } });
}
