'use client';

import { Timestamp } from 'firebase/firestore';
import { operationsFetch } from '@/lib/operations/client';

export type AdminCatalog = 'banners' | 'blog' | 'categorias' | 'consultas' | 'excursionTypes' | 'newsletter' | 'paquetes' | 'secciones';
type CatalogChange =
  | { action: 'create'; data: object }
  | { action: 'update' | 'set'; id: string; data: object }
  | { action: 'delete'; id: string };

export function writeAdminCatalog(collection: AdminCatalog, changes: CatalogChange[]) {
  const body = JSON.stringify({ collection, changes }, function (key, value) {
    const current = this[key];
    return current instanceof Timestamp ? { __baftTimestamp: [current.seconds, current.nanoseconds] }
      : current instanceof Date ? { __baftTimestamp: [Math.floor(current.getTime() / 1000), (current.getTime() % 1000 + 1000) % 1000 * 1_000_000] }
        : value;
  });
  return operationsFetch<{ ids: string[] }>('/api/admin/catalogos', { method: 'POST', body });
}
