'use client';

import { useEffect, useState, useMemo } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { writeAdminCatalog } from '@/lib/admin/catalog-write';
import { db } from '@/lib/firebase';
import { Paquete } from '@/types';
import { deleteBlobByKey, getBlobKeyFromUrl } from '@/lib/utils/blob';
import { duplicatePaquete } from '@/lib/duplicatePaquete';
import { revalidateFrontPaths } from '@/lib/revalidate';
import { loadPackageList, packageList, type PackageRow } from '@/lib/packages/admin-list';
import { preloadPackageDirectory } from '@/components/admin/usePackageDirectory';
import ProtectedRoute from '@/components/admin/ProtectedRoute';
import AdminLayout from '@/components/admin/AdminLayout';
import AdminPagination from '@/components/admin/AdminPagination';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Plus, Loader2, Search, X, User, Users, Sparkles, Eye, Globe, Globe2, GraduationCap, CheckCircle2, XCircle, Star, Music } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { toast } from 'sonner';
import Link from 'next/link';
import DragDropTable from '@/components/admin/DragDropTable';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

type SortState = { key: string; direction: 'asc' | 'desc'; mode: 'default' | 'custom' };

function matchesSearch(paquete: PackageRow, searchTerm: string) {
  if (!searchTerm.trim()) return true;
  const searchLower = searchTerm.toLowerCase().trim();
  return (
    paquete.titulo.toLowerCase().includes(searchLower) ||
    (paquete.destino && paquete.destino.toLowerCase().includes(searchLower)) ||
    paquete.slug.toLowerCase().includes(searchLower) ||
    (paquete.descripcion && paquete.descripcion.toLowerCase().includes(searchLower))
  );
}

function sortPaquetes(items: PackageRow[], sort: SortState) {
  const dir = sort.direction === 'asc' ? 1 : -1;
  const key = sort.key;
  const copy = [...items];

  copy.sort((a, b) => {
    const aVal =
      key === 'orden'
        ? (a.orden ?? 0)
        : key === 'titulo'
          ? (a.titulo ?? '')
          : key === 'destino'
            ? (a.destino ?? '')
            : key === 'tipo'
              ? (a.tipo ?? '')
              : key === 'precio'
                ? (a.precio ?? 0)
                : '';

    const bVal =
      key === 'orden'
        ? (b.orden ?? 0)
        : key === 'titulo'
          ? (b.titulo ?? '')
          : key === 'destino'
            ? (b.destino ?? '')
            : key === 'tipo'
              ? (b.tipo ?? '')
              : key === 'precio'
                ? (b.precio ?? 0)
                : '';

    if (typeof aVal === 'number' && typeof bVal === 'number') return (aVal - bVal) * dir;
    return String(aVal).localeCompare(String(bVal), 'es', { sensitivity: 'base' }) * dir;
  });

  return copy;
}

export default function PaquetesPage() {
  const [paquetes, setPaquetes] = useState<PackageRow[]>(() => packageList.peek()?.rows ?? []);
  const [loading, setLoading] = useState(() => !packageList.peek());
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [duplicateId, setDuplicateId] = useState<string | null>(null);
  const [duplicating, setDuplicating] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(10);
  const [searchTerm, setSearchTerm] = useState('');
  const [sort, setSort] = useState<SortState>({
    key: 'orden',
    direction: 'asc',
    mode: 'default',
  });

  // Contar paquetes destacados
  const destacadosCount = useMemo(() => {
    return paquetes.filter(p => p.destacado).length;
  }, [paquetes]);

  const fetchPaquetes = async () => {
    try {
      const { rows } = await loadPackageList();
      setPaquetes(rows);
    } catch (error) {
      console.error('Error fetching paquetes:', error);
      toast.error('Error al cargar paquetes');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPaquetes();
  }, []);

  const handleDelete = async () => {
    if (!deleteId) return;

    try {
      const paqueteDoc = await getDoc(doc(db, 'paquetes', deleteId));
      if (paqueteDoc.exists()) {
        const paqueteData = paqueteDoc.data() as Paquete;
        const keysToDelete = new Set<string>();

        if (paqueteData.imagenPrincipalKey) keysToDelete.add(paqueteData.imagenPrincipalKey);
        if (paqueteData.imagenTarjetaKey) keysToDelete.add(paqueteData.imagenTarjetaKey);
        if (paqueteData.imagenPortadaKey) keysToDelete.add(paqueteData.imagenPortadaKey);
        if ((paqueteData as any).imagenPortadaMobileKey) keysToDelete.add((paqueteData as any).imagenPortadaMobileKey);
        if ((paqueteData as any).imagenPortadaDesktopKey) keysToDelete.add((paqueteData as any).imagenPortadaDesktopKey);
        const principalFallback = getBlobKeyFromUrl(paqueteData.imagenPrincipal);
        if (principalFallback) keysToDelete.add(principalFallback);
        const portadaMobileFallback = getBlobKeyFromUrl((paqueteData as any).imagenPortadaMobile || '');
        if (portadaMobileFallback) keysToDelete.add(portadaMobileFallback);
        const portadaDesktopFallback = getBlobKeyFromUrl((paqueteData as any).imagenPortadaDesktop || '');
        if (portadaDesktopFallback) keysToDelete.add(portadaDesktopFallback);
        (paqueteData.galeriaKeys ?? []).forEach((key) => {
          if (key) keysToDelete.add(key);
        });
        (paqueteData.galeria ?? []).forEach((url) => {
          const key = getBlobKeyFromUrl(url);
          if (key) keysToDelete.add(key);
        });

        if (keysToDelete.size > 0) {
          toast.info('Eliminando imágenes...', { id: 'delete-images' });
          const deletions = Array.from(keysToDelete);
          const results = await Promise.allSettled(deletions.map((key) => deleteBlobByKey(key)));
          results.forEach((result, idx) => {
            if (result.status === 'rejected') {
              console.error('[paquetes] error borrando archivo:', deletions[idx], result.reason);
            }
          });
          const deletedCount = results.filter((result) => result.status === 'fulfilled').length;
          if (deletedCount > 0) {
            toast.success(`${deletedCount} imágenes eliminadas de R2`, { id: 'delete-images' });
            toast.dismiss('delete-images');
          } else {
            toast.warning('Paquete eliminado, pero hubo errores al eliminar las imágenes', { id: 'delete-images' });
          }
        }
      }

      await writeAdminCatalog('paquetes', [{ action: 'delete', id: deleteId }]);
      toast.success('Paquete eliminado correctamente');
      setPaquetes(previous => previous.filter(item => item.id !== deleteId));
    } catch (error) {
      console.error('Error deleting paquete:', error);
      toast.error('Error al eliminar paquete');
    } finally {
      setDeleteId(null);
    }
  };

  const handleDuplicate = async () => {
    if (!duplicateId) return;

    setDuplicating(true);
    try {
      const result = await duplicatePaquete(duplicateId);
      await revalidateFrontPaths(['/excursiones', `/excursion/${result.paquete.slug}`]);

      const updatedPaquetes = [...paquetes, result.paquete];
      const sortedVisible = sortPaquetes(updatedPaquetes.filter((item) => matchesSearch(item, searchTerm)), sort);
      const visibleIndex = sortedVisible.findIndex((item) => item.id === result.paquete.id);

      setPaquetes(updatedPaquetes);
      if (visibleIndex >= 0) {
        setCurrentPage(Math.floor(visibleIndex / itemsPerPage) + 1);
      }

      toast.success('Excursión duplicada correctamente', {
        description: `Se creó "${result.paquete.titulo}" con un ID nuevo y todos los datos replicados.`,
      });
    } catch (error) {
      console.error('Error duplicando paquete:', error);
      toast.error('Error al duplicar la excursión', {
        description: error instanceof Error ? error.message : 'No se pudo completar la duplicación.',
      });
    } finally {
      setDuplicating(false);
      setDuplicateId(null);
    }
  };

  // Filtrar paquetes por búsqueda
  const paquetesFiltrados = useMemo(() => {
    return paquetes.filter((paquete) => matchesSearch(paquete, searchTerm));
  }, [paquetes, searchTerm]);

  const paquetesOrdenados = useMemo(() => {
    return sortPaquetes(paquetesFiltrados, sort);
  }, [paquetesFiltrados, sort]);

  // Paginación
  const paquetesPaginados = useMemo(() => {
    const startIndex = (currentPage - 1) * itemsPerPage;
    const endIndex = startIndex + itemsPerPage;
    return paquetesOrdenados.slice(startIndex, endIndex);
  }, [paquetesOrdenados, currentPage, itemsPerPage]);

  // Resetear página cuando cambie la búsqueda
  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm]);

  useEffect(() => {
    const last = Math.max(1, Math.ceil(paquetesOrdenados.length / itemsPerPage));
    setCurrentPage(page => Math.min(page, last));
  }, [paquetesOrdenados.length, itemsPerPage]);

  if (loading) {
    return (
      <ProtectedRoute>
        <AdminLayout>
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div className="space-y-2">
                <div className="h-6 w-32 bg-gray-200 rounded-md animate-pulse" />
                <div className="h-4 w-60 bg-gray-200 rounded-md animate-pulse" />
              </div>
              <div className="h-9 w-40 bg-gray-200 rounded-lg animate-pulse" />
            </div>
            <div className="rounded-2xl bg-white shadow-sm ring-1 ring-black/5 p-4 space-y-3">
              <div className="h-9 w-full sm:w-80 bg-gray-200 rounded-xl animate-pulse" />
              <div className="grid gap-2">
                {Array.from({ length: 8 }).map((_, i) => (
                  <div key={`paq-row-${i}`} className="h-12 bg-gray-100 rounded-lg animate-pulse" />
                ))}
              </div>
            </div>
          </div>
        </AdminLayout>
      </ProtectedRoute>
    );
  }

  return (
    <ProtectedRoute>
      <AdminLayout>
        <div className="space-y-6">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div>
              <div className="flex items-center gap-3">
                <h1 className="text-lg font-semibold text-gray-900 tracking-tight">Excursiones</h1>
                {destacadosCount > 0 && (
                  <Badge 
                    variant={destacadosCount >= 9 ? 'destructive' : 'secondary'}
                    className={destacadosCount >= 9 ? 'bg-amber-100 text-amber-800 hover:bg-amber-100' : 'bg-blue-100 text-blue-800 hover:bg-blue-100'}
                  >
                    {destacadosCount}/9 destacados
                  </Badge>
                )}
              </div>
              <p className="text-gray-600 mt-1">
                Gestiona las excursiones
                {destacadosCount >= 9 && (
                  <span className="text-amber-600 ml-2">
                    • Solo los primeros 9 destacados se muestran en el inicio
                  </span>
                )}
              </p>
            </div>
            <Button asChild className="bg-black hover:bg-gray-800 text-white">
              <Link href="/admin/paquetes/nuevo">
                <Plus className="mr-2 h-4 w-4" />
                Nueva Excursion
              </Link>
            </Button>
          </div>

          {/* Búsqueda */}
          <div className="relative max-w-md">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
            <Input
              type="text"
              placeholder="Buscar por título, destino o descripción..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="pl-10"
            />
            {searchTerm && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setSearchTerm('')}
                className="absolute right-1 top-1/2 -translate-y-1/2 h-7 w-7 p-0"
              >
                <X className="h-4 w-4" />
              </Button>
            )}
          </div>

          <DragDropTable
            items={paquetesPaginados}
            collectionName="paquetes"
            renderActionLinks={(item, editHref) => (
              <>
                <Button asChild variant="ghost" size="icon-sm">
                  <Link href={editHref} onMouseEnter={preloadPackageDirectory} onFocus={preloadPackageDirectory}
                    aria-label={`Ver ${item.titulo}`} title="Ver excursión">
                    <Eye aria-hidden="true" />
                  </Link>
                </Button>
                {item.visible && item.slug ? (
                  <Button asChild variant="ghost" size="icon-sm">
                    <Link href={`/excursion/${encodeURIComponent(item.slug)}`} target="_blank" rel="noopener noreferrer"
                      aria-label={`Ver ${item.titulo} en la web (nueva pestaña)`} title="Ver en la web">
                      <Globe aria-hidden="true" />
                    </Link>
                  </Button>
                ) : (
                  <span title="La excursión no está disponible en la web">
                    <Button type="button" variant="ghost" size="icon-sm" disabled aria-label="Vista web no disponible">
                      <Globe aria-hidden="true" />
                    </Button>
                  </span>
                )}
              </>
            )}
            columns={[
              {
                key: 'orden',
                label: 'Orden',
                sortable: true,
                render: (item) => (
                  <div className="flex items-center gap-2">
                    <Badge variant="outline" className="font-mono">
                      #{item.orden}
                    </Badge>
                  </div>
                )
              },
              {
                key: 'titulo',
                label: 'Título',
                sortable: true,
                render: (item) => (
                  <div className="max-w-xs">
                    <span className="font-medium text-gray-900 line-clamp-2">
                      {item.titulo}
                    </span>
                  </div>
                )
              },
              {
                key: 'destino',
                label: 'Destino',
                sortable: true,
                render: (item) => <span className="text-gray-700">{item.destino}</span>
              },
              {
                key: 'tipo',
                label: 'Tipo',
                sortable: true,
                render: (item) => (
                  <Badge variant="outline" className="font-medium">
                    {item.tipo === 'individual' ? (
                      <span className="inline-flex items-center gap-1">
                        <User className="h-3.5 w-3.5" />
                        Individual
                      </span>
                    ) : item.tipo === 'grupal' ? (
                      <span className="inline-flex items-center gap-1">
                        <Users className="h-3.5 w-3.5" />
                        Grupal
                      </span>
                    ) : item.tipo === 'internacional' ? (
                      <span className="inline-flex items-center gap-1">
                        <Globe2 className="h-3.5 w-3.5" />
                        Internacional
                      </span>
                    ) : item.tipo === 'educativo' ? (
                      <span className="inline-flex items-center gap-1">
                        <GraduationCap className="h-3.5 w-3.5" />
                        Educativo
                      </span>
                    ) : item.tipo === 'eventos' ? (
                      <span className="inline-flex items-center gap-1">
                        <Sparkles className="h-3.5 w-3.5" />
                        Eventos
                      </span>
                    ) : item.tipo === 'recitales' ? (
                      <span className="inline-flex items-center gap-1">
                        <Music className="h-3.5 w-3.5" />
                        Recitales
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1">
                        <Sparkles className="h-3.5 w-3.5" />
                        A medida
                      </span>
                    )}
                  </Badge>
                )
              },
              {
                key: 'precio',
                label: 'Precio',
                sortable: true,
                render: (item) => (
                  <span className="font-medium text-gray-900">
                    ${item.precio.toLocaleString('es-AR')}
                  </span>
                )
              },
              {
                key: 'estado',
                label: 'Estado',
                render: (item) => (
                  <div className="flex gap-2 flex-wrap">
                    <Badge 
                      variant={item.visible ? 'default' : 'secondary'}
                      className={item.visible ? 'bg-green-100 text-green-800 hover:bg-green-100 font-medium' : 'font-medium'}
                    >
                      <span className="inline-flex items-center gap-1">
                        {item.visible ? <CheckCircle2 className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}
                        {item.visible ? 'Visible' : 'Oculto'}
                      </span>
                    </Badge>
                    {item.destacado && (
                      <Badge className="bg-black text-white hover:bg-black font-medium">
                        <span className="inline-flex items-center gap-1">
                          <Star className="h-3.5 w-3.5" />
                          Destacado
                        </span>
                      </Badge>
                    )}
                  </div>
                )
              },
            ]}
            onItemsChange={() => {
              packageList.clear();
              void fetchPaquetes();
            }}
            onDelete={setDeleteId}
            onDuplicate={setDuplicateId}
            editPath="/admin/paquetes"
            sort={sort}
            onSortChange={setSort}
          />
          
          {/* Paginación */}
          {paquetesFiltrados.length > 0 && (
            <div className="bg-white rounded-lg shadow">
              <AdminPagination
                currentPage={currentPage}
                totalItems={paquetesFiltrados.length}
                itemsPerPage={itemsPerPage}
                onPageChange={setCurrentPage}
                onItemsPerPageChange={setItemsPerPage}
                itemName="excursiones"
              />
            </div>
          )}
        </div>

        <AlertDialog open={!!deleteId} onOpenChange={() => setDeleteId(null)}>
          <AlertDialogContent className="z-[101]">
            <AlertDialogHeader>
              <AlertDialogTitle>¿Estás seguro?</AlertDialogTitle>
              <AlertDialogDescription>
                Esta accion no se puede deshacer. Se eliminara la excursion permanentemente.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancelar</AlertDialogCancel>
              <AlertDialogAction onClick={handleDelete} className="bg-red-600 hover:bg-red-700 text-white">
                Eliminar
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <AlertDialog open={!!duplicateId} onOpenChange={() => !duplicating && setDuplicateId(null)}>
          <AlertDialogContent className="z-[101]">
            <AlertDialogHeader>
              <AlertDialogTitle>¿Duplicar excursión?</AlertDialogTitle>
              <AlertDialogDescription>
                Se creará una copia de esta excursión para que puedas editarla por separado.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={duplicating}>Cancelar</AlertDialogCancel>
              <AlertDialogAction
                onClick={(event) => {
                  event.preventDefault();
                  void handleDuplicate();
                }}
                disabled={duplicating}
                className="bg-black hover:bg-gray-800 text-white"
              >
                {duplicating ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Duplicando...
                  </>
                ) : (
                  'Duplicar'
                )}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </AdminLayout>
    </ProtectedRoute>
  );
}
