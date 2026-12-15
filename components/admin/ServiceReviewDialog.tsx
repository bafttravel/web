'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { operationsFetch } from '@/lib/operations/client';

const path = '/api/admin/finanzas/servicios';
type Page = { scanned: number; upcoming: number; invalid: number; ids: string[]; cursor: string | null };
const empty = { scanned: 0, upcoming: 0, invalid: 0, due: 0 };
const initial = { completed: 0, skipped: 0, failed: 0 };

export default function ServiceReviewDialog({ onClose, onApplied }: { onClose: () => void; onApplied: () => void }) {
  const [attempt, setAttempt] = useState(0);
  const [summary, setSummary] = useState(empty);
  const [ids, setIds] = useState<string[]>([]);
  const [result, setResult] = useState(initial);
  const [stage, setStage] = useState<'checking' | 'ready' | 'applying' | 'done' | 'error'>('checking');
  const [error, setError] = useState('');
  const applying = stage === 'applying';

  useEffect(() => {
    const controller = new AbortController();
    async function scan() {
      const due: string[] = [];
      let cursor: string | null = null;
      do {
        const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
        const page: Page = await operationsFetch<Page>(path + query, { signal: controller.signal });
        if (controller.signal.aborted) return;
        due.push(...page.ids);
        setSummary(prev => ({
          scanned: prev.scanned + page.scanned, upcoming: prev.upcoming + page.upcoming,
          invalid: prev.invalid + page.invalid, due: prev.due + page.ids.length,
        }));
        cursor = page.cursor;
      } while (cursor);
      setIds(due);
      setStage('ready');
    }
    void scan().catch(issue => {
      if (controller.signal.aborted) return;
      setError(issue instanceof Error ? issue.message : 'No se pudo completar la verificación.');
      setStage('error');
    });
    return () => controller.abort();
  }, [attempt]);

  async function apply() {
    setStage('applying');
    try {
      for (let i = 0; i < ids.length; i += 25) {
        const batch = await operationsFetch<typeof initial>(path, {
          method: 'POST', body: JSON.stringify({ ids: ids.slice(i, i + 25) }),
        });
        setResult(prev => ({
          completed: prev.completed + batch.completed, skipped: prev.skipped + batch.skipped, failed: prev.failed + batch.failed,
        }));
      }
      setStage('done');
    } catch {
      setError('La actualización se interrumpió. Volvé a verificar para continuar con los pendientes.');
      setStage('error');
    } finally {
      onApplied();
    }
  }

  return <Dialog open onOpenChange={open => { if (!open && !applying) onClose(); }}>
    <DialogContent showCloseButton={!applying} className="max-h-[90dvh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>Verificar servicios pendientes</DialogTitle>
        <DialogDescription>
          Se revisan todas las reservas, sin limitarse a la moneda ni a los filtros actuales.
          Sin horario de inicio o salida, se esperan 24 horas desde las 00:00 de la fecha de excursión.
        </DialogDescription>
      </DialogHeader>
      <dl className="grid grid-cols-2 gap-2 text-sm">
        {[
          ['Reservas revisadas', summary.scanned], ['Servicios vencidos', summary.due],
          ['Aún no vencidos', summary.upcoming], ['Fecha u horario por revisar', summary.invalid],
        ].map(([label, value]) => <div key={label} className={label === 'Servicios vencidos' ? 'rounded-xl bg-indigo-50 p-3 text-indigo-800' : 'rounded-xl bg-slate-50 p-3'}>
          <dt>{label}</dt><dd className="text-2xl font-semibold tabular-nums">{value}</dd>
        </div>)}
      </dl>
      <div role="status">
        {stage === 'checking' && <p>Revisando el historial…</p>}
        {stage === 'ready' && (ids.length
          ? 'Se marcarán como realizados solo los servicios vencidos que sigan pendientes. No se registrarán pagos.'
          : 'No hay servicios vencidos para actualizar.')}
        {applying && <p>Procesando {result.completed + result.skipped + result.failed} de {ids.length} servicios…</p>}
        {stage === 'done' && <p>Servicios actualizados: {result.completed}.
          {result.skipped > 0 && ` Ya no correspondía actualizar: ${result.skipped}.`}
          {result.failed > 0 && ` No se pudieron actualizar: ${result.failed}.`}</p>}
      </div>
      {error && <p role="alert" className="text-red-700">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" disabled={applying} onClick={onClose}>Cerrar</Button>
        {stage === 'ready' && ids.length > 0 && <Button onClick={apply}>
          Actualizar {ids.length} {ids.length === 1 ? 'servicio' : 'servicios'}
        </Button>}
        {(error || (stage === 'done' && result.failed > 0)) && <Button onClick={() => {
          setResult(initial); setSummary(empty); setError(''); setStage('checking'); setAttempt(value => value + 1);
        }}>Volver a verificar</Button>}
      </div>
    </DialogContent>
  </Dialog>;
}
