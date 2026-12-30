'use client';

import { use, useRef, useState, useEffect, useMemo } from 'react';
import { packageAddonsSchema } from '@/lib/packages/package-addons';
import { useRouter } from 'next/navigation';
import { operationsFetch } from '@/lib/operations/client';
import { doc, getDocFromServer } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { uploadImage } from '@/lib/utils/upload';
import { deleteBlobByKey, getBlobKeyFromUrl } from '@/lib/utils/blob';
import { useForm, type FieldErrors } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import ProtectedRoute from '@/components/admin/ProtectedRoute';
import AdminLayout from '@/components/admin/AdminLayout';
import { toast } from 'sonner';
import { slugify } from '@/lib/utils/slugify';
import { revalidateFrontPaths } from '@/lib/revalidate';
import type { Paquete, Categoria } from '@/types';
import PackageForm from '@/components/admin/PackageForm';
import { usePackageDirectory } from '@/components/admin/usePackageDirectory';
import { usePackageEditorState } from '@/components/admin/usePackageEditorState';
import {
  countFeaturedPackages,
  createExcursionType,
  fetchActiveCategorias,
  subscribeExcursionTypes,
} from '@/lib/packages/admin-queries';
import { syncPackageCategoryData } from '@/lib/packages/category-utils';
import { normalizePeopleCategories } from '@/lib/packages/people-categories';
import { isManualBookingEnabled } from '@/lib/packages/resolve-departure';
import {
  collectFormErrorMessages,
  countFormErrors,
  findFirstErrorPath,
  getFieldLabelFromPath,
} from '@/lib/packages/admin-submit-feedback';
import {
  getInvalidPackageSalidasSummary,
  buildPackageAdminPayload,
  dataURLtoFile,
  normalizePackageCategoryIds,
  normalizePackageTypes,
  packageAdminDefaultValues,
  packageAdminFormSchema,
  type PackageAdminFormData,
} from '@/lib/packages/admin-form';
import type { ExcursionTypeOption } from '@/lib/packages/package-types';

export default function EditarPaquetePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [loadedId, setLoadedId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [submitState, setSubmitState] = useState<'idle' | 'validating' | 'saving' | 'error'>('idle');
  const [submitMessage, setSubmitMessage] = useState('');
  const [currentPackage, setCurrentPackage] = useState<Paquete | null>(null);
  const [categorias, setCategorias] = useState<Categoria[]>([]);
  const [excursionTypes, setExcursionTypes] = useState<ExcursionTypeOption[]>([]);
  const [destacadosCount, setDestacadosCount] = useState(0);
  const [wasDestacado, setWasDestacado] = useState(false);
  const router = useRouter();
  const defaultCondiciones = useMemo(() => [], []);
  const editor = usePackageEditorState({ defaultCondiciones });
  const hydrateFromPackage = editor.hydrateFromPackage;

  const [revision, reload] = useState(0);
  const [generation, remount] = useState(0);
  const [problem, setProblem] = useState<{ path: string; index?: number }>();
  const submitLock = useRef(false);
  const operationsRevision = useRef<string | null>(null);
  const uploads = useRef(new Map<string, { url: string; key: string }>());

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    getValues,
    reset,
    control,
    formState: { errors },
  } = useForm<PackageAdminFormData>({
    resolver: zodResolver(packageAdminFormSchema),
    defaultValues: packageAdminDefaultValues,
  });

  const directory = usePackageDirectory();
  useEffect(() => {
    const controller = new AbortController();
    const fetchData = async () => {
      try {
        const [catData, destacadosOtros, docSnap, privateData] = await Promise.all([
          fetchActiveCategorias(), countFeaturedPackages(id), getDocFromServer(doc(db, 'paquetes', id)),
          operationsFetch<{ operations: NonNullable<PackageAdminFormData['operations']>; revision: string | null }>(
            `/api/admin/package-operations?id=${encodeURIComponent(id)}`, { signal: controller.signal }),
        ]);
        if (controller.signal.aborted) return;
        setCategorias(catData);
        setDestacadosCount(destacadosOtros);

        if (docSnap.exists()) {
          const data = syncPackageCategoryData(docSnap.data() as Paquete, catData);
          // Las salidas importadas pueden carecer de un identificador único.
          const seen = new Set<string>();
          data.salidas = data.salidas?.map((row) => {
            const id = row.id?.trim() || '';
            const unique = id && !seen.has(id) ? id : `salida-${crypto.randomUUID()}`;
            seen.add(unique);
            return unique === row.id ? row : { ...row, id: unique };
          });
          setCurrentPackage(data);
          setWasDestacado(data.destacado); // Guardar estado original
          setValue('titulo', data.titulo);
          operationsRevision.current = privateData.revision;
          setValue('operations', privateData.operations);
          setValue('descripcion', data.descripcionLarga || data.descripcion);
          setValue('descripcionCorta', data.descripcionCorta || '');
          setValue('mostrarItinerario', Boolean(data.mostrarItinerario));
          setValue(
            'itinerarioSteps',
            Array.isArray(data.itinerarioSteps) && data.itinerarioSteps.length > 0
              ? data.itinerarioSteps.map((step) => ({ ...step, titulo: step.titulo ?? '', descripcion: step.descripcion ?? '' }))
              : data.itinerario
                ? [{ id: `step-${Date.now()}`, titulo: '', descripcion: data.itinerario }]
                : []
          );
          setValue('mapaGoogleEmbedUrl', data.mapaGoogleEmbedUrl || '');
          setValue('categoriaIds', normalizePackageCategoryIds(data.categoriaIds ?? [], data.categoriaId ?? null));
          setValue('tipos', normalizePackageTypes(data.tipos ?? [data.tipo]));
          setValue('precio', data.precio);
          setValue('tarifaEspecialHabilitada', Boolean(data.precioDescuentoPrimerosCupos));
          setValue('tarifaEspecialPrecio', data.precioDescuentoPrimerosCupos ?? 0);
          setValue('tarifaEspecialFechaLimite', data.tarifaEspecialFechaLimite || '');
          setValue('moneda', data.moneda || 'ARS');
          setValue('mostrarDesde', data.mostrarDesde ?? true); // Default true para retrocompatibilidad
          setValue('duracion', data.duracion);
          setValue('reservasHabilitadas', data.bookingConfig?.enabled !== false);
          setValue('manualBookingEnabled', isManualBookingEnabled(data));
          const maxPersonas = data.bookingConfig?.maxPeoplePerBooking ?? data.capacidadMaxima ?? 6;
          setValue('maxPersonasPorReserva', maxPersonas);
          setValue(
            'minLeadHours',
            typeof data.bookingConfig?.minLeadHours === 'number'
              ? Math.max(0, Math.floor(Number(data.bookingConfig.minLeadHours)))
              : 48
          );
          setValue('peopleCategories', normalizePeopleCategories(data.bookingConfig?.peopleCategories, maxPersonas));
          setValue('visible', data.visible);
          setValue('destacado', data.destacado);
          setValue('ctaWhatsApp', data.ctaWhatsApp);
          reset(getValues());
          hydrateFromPackage(data, { getBlobKeyFromUrl });

          setProblem(undefined);
          setSubmitState('idle');
          setSubmitMessage('');
          uploads.current.clear();
          remount((n) => n + 1);
        } else {
          setCurrentPackage(null);
          toast.error('Excursion no encontrada');
          router.push('/admin/paquetes');
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        setCurrentPackage(null);
        console.error('Error fetching data:', error);
        toast.error('Error al cargar datos');
      } finally {
        if (!controller.signal.aborted) setLoadedId(id);
      }
    };

    fetchData();
    return () => controller.abort();
  }, [revision, getValues, hydrateFromPackage, id, reset, router, setValue]);

  useEffect(() => {
    const unsubscribe = subscribeExcursionTypes(
      (items) => setExcursionTypes(items),
      (error) => {
        console.error('Error syncing excursion types:', error);
      }
    );

    return () => unsubscribe();
  }, []);

  const handleCreateExcursionType = async (label: string) => {
    const created = await createExcursionType(label);
    toast.success('Tipo creado correctamente');
    return created;
  };

  const onSubmit = async (data: PackageAdminFormData) => {
    function reject(path: string, message: string, index?: number) {
      setProblem({ path, index });
      setSubmitState('error');
      setSubmitMessage(message);
      toast.error(message);
    }
    if (!currentPackage || !data.operations) return reject('operations', 'No se cargaron las condiciones comerciales.');
    const invalid = getInvalidPackageSalidasSummary(editor.salidas);
    if (invalid.invalidCount) return reject('salidas', invalid.reasons[0]);
    const validated = packageAddonsSchema.safeParse(
      editor.addons.map((item) => ({ ...item, title: item.title.trim(), image: item.image.startsWith('data:') ? '' : item.image }))
    );
    if (!validated.success) {
      const issue = validated.error.issues[0];
      return reject('addons', issue.message, Number(issue.path[0] ?? 0));
    }
    const badPrice = editor.addons.findIndex((item) => item.price <= 0);
    if (badPrice >= 0) return reject('addons', 'El precio por reserva debe ser mayor a cero.', badPrice);
    const incomplete = editor.condicionesItems.findIndex((c) => !!c.titulo.trim() !== !!c.texto.trim());
    if (incomplete >= 0)
      return reject('condiciones', 'Completá el título y el texto de la condición ' + (incomplete + 1) + '.', incomplete);
    if (!editor.imagenTarjetaPreview[0] || !editor.imagenPortadaMobilePreview[0] || !editor.imagenPortadaDesktopPreview[0])
      return reject('imagenes', 'Cargá la tarjeta, la portada móvil y la portada PC.');
    setSaving(true);
    setSubmitState('saving');
    setSubmitMessage('Preparando los cambios para guardar…');
    async function asset(url: string, name: string, key?: string | null) {
      if (!url.startsWith('data:')) return { url, key: key || getBlobKeyFromUrl(url) || '' };
      const cached = uploads.current.get(url);
      if (cached) return cached;
      const result = await uploadImage(dataURLtoFile(url, 'paquete-' + name + '-' + Date.now() + '.jpg'));
      uploads.current.set(url, result);
      return result;
    }
    try {
      const finalCard = await asset(editor.imagenTarjetaPreview[0], 'card', editor.imagenTarjetaKey);
      const finalCoverMobile = await asset(editor.imagenPortadaMobilePreview[0], 'mobile', editor.imagenPortadaMobileKey);
      const finalCoverDesktop = await asset(editor.imagenPortadaDesktopPreview[0], 'desktop', editor.imagenPortadaDesktopKey);
      const gallery = [];
      for (const image of editor.galleryAssets) gallery.push(await asset(image.url, 'gallery', image.key));
      const galeriaUrls = gallery.map((x) => x.url);
      const galeriaKeys = gallery.map((x) => x.key);
      const addons = [];
      for (const item of editor.addons) {
        if (!item.image.startsWith('data:')) {
          addons.push(item);
          continue;
        }
        const image = await asset(item.image, 'addon');
        addons.push({ ...item, image: image.url, imageKey: image.key });
      }
      const slug = slugify(data.titulo);

      const sanitizedData = {
        slug,
        ...buildPackageAdminPayload({
          data,
          categorias,
          includeItems: editor.includeItems,
          selectedTransportes: editor.selectedTransportes,
          tagItems: editor.tagItems,
          noIncludeItems: editor.noIncludeItems,
          condicionesItems: editor.condicionesItems,
          addons,
          salidas: editor.salidas,
          fechaVencimiento: editor.fechaVencimiento,
          imageData: {
            imagenPrincipal: finalCard.url,
            imagenPrincipalKey: finalCard.key,
            imagenTarjeta: finalCard.url,
            imagenTarjetaKey: finalCard.key,
            imagenPortada: finalCoverDesktop.url,
            imagenPortadaKey: finalCoverDesktop.key,
            imagenPortadaMobile: finalCoverMobile.url,
            imagenPortadaMobileKey: finalCoverMobile.key,
            imagenPortadaDesktop: finalCoverDesktop.url,
            imagenPortadaDesktopKey: finalCoverDesktop.key,
            galeria: galeriaUrls,
            galeriaKeys,
          },
          existingBookingConfig: currentPackage?.bookingConfig ?? null,
          extra: undefined,
        }),
      };

      const previousDates = currentPackage.bookingConfig?.dates;
      if (previousDates) {
        // A package price edit must not rewrite historical rates or reopen disabled dates.
        const previousByDate = new Map(previousDates.map((row) => [row.date, row]));
        const oldRates = new Map(currentPackage.salidas?.map((row) => [row.fecha, row.precio]));
        const dates = sanitizedData.bookingConfig.dates.map((row) => {
          const previous = previousByDate.get(row.date);
          if (!previous) return row;
          return oldRates.get(row.date) === row.price ? previous : { ...previous, price: row.price };
        });
        const unchanged = JSON.stringify(currentPackage.salidas ?? []) === JSON.stringify(editor.salidas);
        Object.assign(
          sanitizedData.bookingConfig,
          unchanged ? { dates: previousDates, hasSpecificDates: currentPackage.bookingConfig?.hasSpecificDates } : { dates }
        );
      }
      const result = await operationsFetch<{ id: string }>('/api/admin/package-operations', {
        method: 'POST',
        body: JSON.stringify({
          id,
          package: sanitizedData,
          revision: operationsRevision.current,
          operations: data.operations,
          removeSpecialPrice: !data.tarifaEspecialHabilitada,
        }),
      });
      if (result.id !== id) throw new Error('No se pudo verificar el identificador guardado.');
      // Imported extras can share URLs with other excursions; they are not owned by this editor.
      const retained = new Set([
        finalCard.key,
        finalCoverMobile.key,
        finalCoverDesktop.key,
        ...galeriaKeys,
        ...addons.map((a) => a.imageKey || getBlobKeyFromUrl(a.image)),
      ]);
      const previous = new Set([
        editor.originalImagenTarjetaKey,
        editor.originalImagenPortadaMobileKey,
        editor.originalImagenPortadaDesktopKey,
        ...editor.originalGaleriaKeys,
      ]);
      const cleanup = Array.from(previous).filter((key): key is string => !!key && !retained.has(key));
      const tasks = await Promise.allSettled([
        revalidateFrontPaths(['/excursiones', '/excursion/' + slug]),
        ...cleanup.map((key) => deleteBlobByKey(key)),
      ]);
      if (tasks.some((x) => x.status === 'rejected'))
        toast.warning('Paquete guardado. Quedaron tareas de actualización o limpieza pendientes.');
      else toast.success('Excursión guardada.');
      setLoadedId(null);
      reload((n) => n + 1);
    } catch (error) {
      setSubmitState('error');
      const message = error instanceof Error ? error.message : 'No se pudo confirmar el guardado. Revisá la conexión.';
      if (/hotel|proveedor|condiciones comerciales/i.test(message)) setProblem({ path: 'operations' });
      setSubmitMessage(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  };
  const onInvalid = (formErrors: FieldErrors<PackageAdminFormData>) => {
    const totalErrors = countFormErrors(formErrors as Record<string, unknown>);
    const firstPath = findFirstErrorPath(formErrors as Record<string, unknown>);
    const firstError = collectFormErrorMessages(formErrors as Record<string, unknown>)[0];
    const firstFieldLabel = getFieldLabelFromPath(firstError?.path ?? firstPath);
    const detailedMessage = firstError?.message ? `${firstFieldLabel ? `${firstFieldLabel}: ` : ''}${firstError.message}` : '';
    setSubmitState('error');
    setSubmitMessage(
      detailedMessage ||
        (totalErrors > 0
          ? `Revisa ${totalErrors} campo${totalErrors === 1 ? '' : 's'} antes de guardar. Te lleve al primero.`
          : 'Hay datos pendientes para poder guardar los cambios.')
    );
    toast.error(
      detailedMessage ||
        (totalErrors > 0
          ? `Revisa ${totalErrors} campo${totalErrors === 1 ? '' : 's'} antes de guardar`
          : 'Hay datos pendientes para poder guardar')
    );
    setProblem({ path: firstPath ?? 'titulo' });
  };

  if (loadedId !== id || (currentPackage && !directory.directory && !directory.directoryError)) {
    return (
      <ProtectedRoute>
        <AdminLayout>
          <div role="status" aria-label="Cargando excursión" className="space-y-5 motion-safe:animate-pulse">
            <div className="h-24 rounded-xl bg-white" />
            <div className="h-12 rounded-xl bg-white" />
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="h-72 rounded-xl bg-white" />
              <div className="h-48 rounded-xl bg-white" />
            </div>
          </div>
        </AdminLayout>
      </ProtectedRoute>
    );
  }

  if (!currentPackage)
    return (
      <ProtectedRoute>
        <AdminLayout>
          <div role="alert">
            No se pudo leer la excursión del servidor.{' '}
            <button
              onClick={() => {
                setLoadedId(null);
                reload((n) => n + 1);
              }}
            >
              Reintentar
            </button>
          </div>
        </AdminLayout>
      </ProtectedRoute>
    );
  return (
    <ProtectedRoute>
      <AdminLayout>
        <form
          noValidate
          onSubmit={async (event) => {
            event.preventDefault();
            const button = (event.nativeEvent as SubmitEvent).submitter;
            if (!button?.hasAttribute('data-package-save') || button.matches(':disabled') || submitLock.current) return;
            submitLock.current = true;
            setProblem(undefined);
            setSubmitState('validating');
            setSubmitMessage('Validando cambios…');
            try {
              await handleSubmit(onSubmit, onInvalid)(event);
            } finally {
              submitLock.current = false;
            }
          }}
        >
          <PackageForm
            {...directory}
            key={id + ':' + generation}
            problem={problem}
            onDiscard={() => {
              reset();
              hydrateFromPackage(currentPackage, { getBlobKeyFromUrl });
              uploads.current.clear();
              setSubmitState('idle');
              setProblem(undefined);
              remount((n) => n + 1);
            }}
            mode="edit"
            categorias={categorias}
            excursionTypes={excursionTypes}
            onCreateExcursionType={handleCreateExcursionType}
            register={register}
            control={control}
            watch={watch}
            setValue={setValue}
            errors={errors}
            includeItems={editor.includeItems}
            onIncludeItemsChange={editor.setIncludeItems}
            selectedTransportes={editor.selectedTransportes}
            onSelectedTransportesChange={editor.setSelectedTransportes}
            noIncludeItems={editor.noIncludeItems}
            onNoIncludeItemsChange={editor.setNoIncludeItems}
            condicionesItems={editor.condicionesItems}
            onCondicionesItemsChange={editor.setCondicionesItems}
            addons={editor.addons}
            onAddonsChange={editor.setAddons}
            salidas={editor.salidas}
            onSalidasChange={editor.setSalidas}
            imagenTarjetaPreview={editor.imagenTarjetaPreview}
            onImagenTarjetaChange={editor.handleImagenTarjetaChange}
            imagenPortadaMobilePreview={editor.imagenPortadaMobilePreview}
            onImagenPortadaMobileChange={editor.handleImagenPortadaMobileChange}
            imagenPortadaDesktopPreview={editor.imagenPortadaDesktopPreview}
            onImagenPortadaDesktopChange={editor.handleImagenPortadaDesktopChange}
            galeriaPreview={editor.galeriaPreview}
            onGaleriaChange={editor.handleGaleriaChange}
            destacadosCount={destacadosCount}
            wasDestacado={wasDestacado}
            currentId={id}
            loading={saving}
            submitState={submitState}
            submitMessage={submitMessage}
            savedVisible={currentPackage?.visible}
          />
        </form>
      </AdminLayout>
    </ProtectedRoute>
  );
}
