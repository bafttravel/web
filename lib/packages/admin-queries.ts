import { Timestamp, collection, getDocs, onSnapshot, orderBy, query, where, type QuerySnapshot, type DocumentData } from 'firebase/firestore';
import { writeAdminCatalog } from '@/lib/admin/catalog-write';
import { db } from '@/lib/firebase';
import { loadPackageMetadata } from './admin-list';
import type { Categoria } from '@/types';
import {
  humanizeExcursionType,
  normalizeExcursionTypeValue,
  type ExcursionTypeOption,
} from '@/lib/packages/package-types';

export async function fetchActiveCategorias(): Promise<Categoria[]> {
  const categoriasQuery = query(collection(db, 'categorias'), where('activa', '==', true));
  const categoriasSnapshot = await getDocs(categoriasQuery);
  return categoriasSnapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() } as Categoria));
}

export async function countFeaturedPackages(excludeId?: string): Promise<number> {
  const { featured } = await loadPackageMetadata();
  return featured.filter(id => id !== excludeId).length;
}

export async function fetchExcursionTypes(): Promise<ExcursionTypeOption[]> {
  const [typesSnapshot, packagesSnapshot] = await Promise.all([
    getDocs(query(collection(db, 'excursionTypes'), orderBy('label', 'asc'))),
    loadPackageMetadata(),
  ]);
  return mergeExcursionTypeOptions(
    mapExcursionTypesSnapshot(typesSnapshot),
    packageTypes(packagesSnapshot.types)
  );
}

function mapExcursionTypesSnapshot(snapshot: QuerySnapshot<DocumentData>): ExcursionTypeOption[] {
  return snapshot.docs
    .map((doc) => {
      const data = doc.data() as { label?: unknown; value?: unknown; active?: unknown };
      if (data.active === false) return null;

      const label = String(data.label ?? '').trim();
      const value = normalizeExcursionTypeValue(data.value ?? label);
      if (!label || !value) return null;

      return {
        id: doc.id,
        label,
        value,
      } satisfies ExcursionTypeOption;
    })
    .filter((item): item is ExcursionTypeOption => Boolean(item));
}

function packageTypes(values: string[]): ExcursionTypeOption[] {
  return values
    .map((value) => ({
      id: `package-${value}`,
      value,
      label: humanizeExcursionType(value) || value,
    }))
    .sort((a, b) => a.label.localeCompare(b.label, 'es'));
}

function mergeExcursionTypeOptions(
  firestoreTypes: ExcursionTypeOption[],
  packageTypes: ExcursionTypeOption[]
): ExcursionTypeOption[] {
  const merged = new Map<string, ExcursionTypeOption>();

  for (const item of packageTypes) {
    merged.set(item.value, item);
  }

  for (const item of firestoreTypes) {
    merged.set(item.value, item);
  }

  return Array.from(merged.values()).sort((a, b) => a.label.localeCompare(b.label, 'es'));
}

export function subscribeExcursionTypes(
  onChange: (items: ExcursionTypeOption[]) => void,
  onError?: (error: Error) => void
) {
  const typesQuery = query(collection(db, 'excursionTypes'), orderBy('label', 'asc'));
  let currentFirestoreTypes: ExcursionTypeOption[] = [];
  let currentPackageTypes: ExcursionTypeOption[] = [];

  const emit = () => {
    onChange(mergeExcursionTypeOptions(currentFirestoreTypes, currentPackageTypes));
  };

  const unsubscribeTypes = onSnapshot(
    typesQuery,
    (snapshot) => {
      currentFirestoreTypes = mapExcursionTypesSnapshot(snapshot);
      emit();
    },
    (error) => {
      onError?.(error);
    }
  );

  let active = true;
  void Promise.resolve(loadPackageMetadata()).then(({ types }) => {
    if (!active) return;
    currentPackageTypes = packageTypes(types);
    emit();
  }).catch(error => { if (active) onError?.(error); });

  return () => {
    unsubscribeTypes();
    active = false;
  };
}

export async function createExcursionType(label: string): Promise<ExcursionTypeOption> {
  const normalizedLabel = String(label ?? '').trim();
  const normalizedValue = normalizeExcursionTypeValue(normalizedLabel);

  if (!normalizedLabel || !normalizedValue) {
    throw new Error('Debes ingresar un tipo válido.');
  }

  const existingTypes = await fetchExcursionTypes();
  const existing = existingTypes.find((item) => item.value === normalizedValue);
  if (existing) return existing;

  const { ids: [id] } = await writeAdminCatalog('excursionTypes', [{ action: 'create', data: {
    label: normalizedLabel,
    value: normalizedValue,
    active: true,
    createdAt: Timestamp.now(),
  } }]);

  return {
    id,
    label: normalizedLabel,
    value: normalizedValue,
  };
}
