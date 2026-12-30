'use client';

import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import type { Salida } from '@/types';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import PackageForm from '@/components/admin/PackageForm';
import { usePackageEditorState } from '@/components/admin/usePackageEditorState';
import { DEFAULT_CONDICIONES, packageAdminDefaultValues, packageAdminFormSchema, type PackageAdminFormData } from '@/lib/packages/admin-form';

const category = {
  id: 'patagonia', nombre: 'Patagonia', slug: 'patagonia', descripcion: '', orden: 0,
  destacada: false, activa: true, fechaCreacion: new Date('2026-01-01'),
};
const excursionType = { id: 'naturaleza', value: 'naturaleza', label: 'Naturaleza' };
const defaultCondiciones = DEFAULT_CONDICIONES.map((condition) => ({ ...condition }));
const getAddonToken = async () => 'preview-test-token';

export default function ExcursionEditorPreview({ mode,directory }: { mode: 'create' | 'edit';directory:import('@/lib/operations/types').Counterparty[] }) {
  const editor = usePackageEditorState({ defaultCondiciones });
  const sample = useSearchParams().get('departures') === 'season';
  const [season] = useState<Salida[]>(() => sample ? [
    { id: 'past', fecha: '2020-01-01', precio: 500, moneda: 'ARS', ciudadSalida: 'Salta' },
    ...Array.from({ length: 265 }, (_, i): Salida => ({
      id: `season-${i}`, fecha: new Date(Date.UTC(2035, 0, i+1)).toISOString().slice(0,10),
      precio: i===1 ? 100 : 395000, moneda: i===1 ? 'USD' : 'ARS', ciudadSalida: 'Córdoba',
    })),
  ] : []);
  const [salidas, setSalidas] = useState(season);
  const [cover, setCover] = useState(mode === 'edit' ? ['/images/pexels-igor-fedoriv-315288-1260991.jpg'] : []);
  const [result, setResult] = useState('');
  const { register, control, watch, setValue, handleSubmit, reset, formState: { errors } } = useForm<PackageAdminFormData>({
    resolver: zodResolver(packageAdminFormSchema),
    defaultValues: {
      ...packageAdminDefaultValues, titulo: mode === 'edit' ? 'Pasarelas del glaciar' : '',
      descripcion: '<p>Un recorrido panorámico por los senderos y miradores del glaciar.</p>',
      categoriaIds: [category.id], tipos: [excursionType.value], duracion: '8 horas', precio: 85000, destacado: false,
    },
  });

  return <form onSubmit={handleSubmit(({ titulo }) => setResult(`Formulario enviado: ${titulo}`), () => setResult('Formulario inválido'))}>
    <PackageForm mode={mode} onDiscard={()=>{reset();editor.setAddons([]);setSalidas(season);editor.setIncludeItems([])}} categorias={[category]} excursionTypes={[excursionType]} onCreateExcursionType={async () => null}
      directory={directory} getAddonToken={getAddonToken} register={register} control={control} watch={watch} setValue={setValue} errors={errors}
      includeItems={editor.includeItems} onIncludeItemsChange={editor.setIncludeItems}
      selectedTransportes={editor.selectedTransportes} onSelectedTransportesChange={editor.setSelectedTransportes}
      noIncludeItems={editor.noIncludeItems} onNoIncludeItemsChange={editor.setNoIncludeItems}
      condicionesItems={editor.condicionesItems} onCondicionesItemsChange={editor.setCondicionesItems}
      addons={editor.addons} onAddonsChange={editor.setAddons} salidas={salidas} onSalidasChange={setSalidas}
      imagenTarjetaPreview={editor.imagenTarjetaPreview} onImagenTarjetaChange={editor.setImagenTarjetaPreview}
      imagenPortadaMobilePreview={editor.imagenPortadaMobilePreview} onImagenPortadaMobileChange={editor.setImagenPortadaMobilePreview}
      imagenPortadaDesktopPreview={cover} onImagenPortadaDesktopChange={setCover}
      galeriaPreview={editor.galeriaPreview} onGaleriaChange={editor.setGaleriaPreview} destacadosCount={0}
      savedVisible={mode === 'edit' ? true : undefined} loading={false} />
    <output className="sr-only" aria-label="Resultado del formulario de prueba">{result}</output>
  </form>;
}
