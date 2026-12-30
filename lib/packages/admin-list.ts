'use client';
import type { Paquete } from '@/types';
import { adminResource } from '@/lib/admin/session-cache';
import { operationsFetch } from '@/lib/operations/client';

export type PackageRow = Pick<Paquete, 'id' | 'titulo' | 'slug' | 'tipo' | 'destino' | 'precio' | 'orden' | 'descripcion' | 'visible' | 'destacado'>;
type PackageIndex = { rows: PackageRow[]; featured: string[]; types: string[] };
const path = '/api/admin/paquetes/listado';
export const packageList = adminResource<PackageIndex>(20_000);
const metadata = adminResource<PackageIndex>(20_000);
export const loadPackageList = () => packageList.read(() => operationsFetch<PackageIndex>(path));
export const loadPackageMetadata = () => packageList.fresh() ?? metadata.read(() => operationsFetch<PackageIndex>(`${path}?metadata=1`));
