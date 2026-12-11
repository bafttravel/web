'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import AdminLayout from '@/components/admin/AdminLayout';
import ProtectedRoute from '@/components/admin/ProtectedRoute';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { operationsFetch } from '@/lib/operations/client';
import { getAuthInstance } from '@/lib/firebase';
import type { EditableAccount } from '@/lib/auth/access';

type AccountPage = { accounts: EditableAccount[]; next: string | null };

function UserDirectory() {
  const uid = useSearchParams().get('uid');
  const router = useRouter();
  const [cursors, setCursors] = useState<string[]>([]);
  const [page, setPage] = useState<AccountPage | null>(null);
  const [editing, setEditing] = useState<EditableAccount | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const cursor = cursors.at(-1) ?? '';

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams(uid ? { uid } : cursor ? { cursor } : {});
    operationsFetch<AccountPage>(`/api/admin/usuarios?${query}`, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setPage(result); })
      .catch((failure) => { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'No se pudieron cargar las cuentas.'); });
    return () => controller.abort();
  }, [cursor, uid, reload]);

  async function save() {
    if (!editing) return;
    setSaving(true);
    try {
      const { uid, admin, vendor } = editing;
      const { account } = await operationsFetch<{ account: EditableAccount }>('/api/admin/usuarios', {
        method: 'PATCH', body: JSON.stringify({ uid, admin, vendor }),
      });
      setPage((current) => current && { ...current, accounts: current.accounts.map((row) => row.uid === account.uid ? account : row) });
      setEditing(null);
      toast.success('Permisos actualizados');
      if (!account.admin && getAuthInstance().currentUser?.uid === account.uid) router.replace('/admin/login');
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : 'No se pudieron guardar los roles.');
    } finally {
      setSaving(false);
    }
  }

  return <div className="space-y-5">
    <header className="admin-page-heading"><p className="admin-eyebrow">ADMINISTRACIÓN</p><h1>Usuarios y roles</h1>
      <p>Elegí qué paneles puede abrir cada cuenta. Las credenciales de acceso se conservan.</p></header>
    {uid && <Button asChild variant="outline"><Link href="/admin/usuarios">Ver todas las cuentas</Link></Button>}
    {error && <div role="alert"><p>{error}</p><Button type="button" variant="outline" onClick={() => { setError(''); setReload((value) => value + 1); }}>Reintentar</Button></div>}
    {!page && !error && <p role="status">Cargando cuentas…</p>}
    {page && <div className="admin-data-table overflow-x-auto">
      <table aria-label="Roles de usuarios" className="min-w-[580px]">
        <thead><tr><th scope="col">Cuenta</th><th scope="col">Accesos</th><th scope="col">Acciones</th></tr></thead>
        <tbody>{page.accounts.map((account) => <tr key={account.uid}>
          <td><strong>{account.name || account.email}</strong>{account.name && <p className="admin-cell-secondary">{account.email}</p>}</td>
          <td>{account.disabled ? 'Cuenta deshabilitada' :
            [
              account.superAdmin ? 'Superadministrador' : account.admin && 'Administrador absoluto',
              account.protectedAdmin && !account.superAdmin && 'Superadministrador pendiente de activación',
              account.vendor && 'Vendedor',
            ].filter(Boolean).join(' · ') || 'Sin accesos'}</td>
          <td><Button type="button" variant="outline" size="sm" onClick={() => setEditing(account)}>Editar roles</Button></td>
        </tr>)}</tbody>
      </table>
      {!page.accounts.length && <p>No hay cuentas para mostrar.</p>}
    </div>}
    {!uid && page && <nav aria-label="Paginación de cuentas" className="flex gap-2">
      <Button type="button" variant="outline" disabled={!cursors.length} onClick={() => {
        setPage(null); setError(''); setCursors(cursors.slice(0, -1));
      }}>Anterior</Button>
      <Button type="button" variant="outline" disabled={!page.next} onClick={() => {
        if (page.next) { setPage(null); setError(''); setCursors([...cursors, page.next]); }
      }}>Siguiente</Button>
    </nav>}
    <Dialog open={Boolean(editing)} onOpenChange={(open) => { if (!open && !saving) setEditing(null); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Editar roles</DialogTitle><DialogDescription>{editing?.email}</DialogDescription></DialogHeader>
        {editing && <div className="space-y-4">
          <label className="flex items-center gap-2">
            <Checkbox checked={editing.admin} disabled={saving || editing.protectedAdmin || editing.disabled && !editing.admin}
              onCheckedChange={(value) => setEditing({ ...editing, admin: value === true })} />
            {editing.superAdmin ? 'Superadministrador' : 'Administrador absoluto'}
          </label>
          <p className="text-sm text-slate-600">{editing.protectedAdmin
            ? 'Este acceso está reservado y no se modifica desde el panel.'
            : 'Puede usar todo el panel de administración y gestionar permisos de otras cuentas.'}</p>
          <label className="flex items-center gap-2">
            <Checkbox checked={editing.vendor} disabled={saving || editing.disabled || !editing.vendorId}
              onCheckedChange={(value) => setEditing({ ...editing, vendor: value === true })} />
            Vendedor
          </label>
          {!editing.vendorId && <p className="text-sm text-slate-600">Para habilitar este rol, creá una ficha con el mismo correo en <Link href="/admin/vendedores" className="underline">Vendedores</Link>.</p>}
        </div>}
        <DialogFooter><Button type="button" disabled={saving} onClick={() => void save()}>{saving ? 'Guardando…' : 'Guardar roles'}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </div>;
}

export default function UsersPage() {
  return <ProtectedRoute><AdminLayout><Suspense fallback={<p>Cargando cuentas…</p>}><UserDirectory /></Suspense></AdminLayout></ProtectedRoute>;
}
