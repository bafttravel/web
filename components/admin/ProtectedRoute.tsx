'use client';

import { createContext, useContext, useEffect, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useAuth } from '@/hooks/useAuth';
import { validateAdminDomain } from '@/lib/auth/authConfig';
import { loadAccountAccess, useAccountAccess } from '@/lib/auth/access-client';
import AdminLayout from './AdminLayout';
import { Button } from '@/components/ui/button';

const AuthorizedAdmin = createContext(false);

export function AdminPanelLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  if (pathname === '/admin/login' || pathname.startsWith('/admin/login/')) return children;
  return <AdminGate>{children}</AdminGate>;
}

export default function ProtectedRoute({ children }: { children: ReactNode }) {
  const authorizedByLayout = useContext(AuthorizedAdmin);
  return authorizedByLayout ? children : <AdminGate>{children}</AdminGate>;
}

function AdminGate({ children }: { children: ReactNode }) {
  const { user, loading, error: authError } = useAuth();
  const router = useRouter();
  const domainValid = loading || validateAdminDomain();
  const { access, error, loading: checking } = useAccountAccess(domainValid ? user : null);
  const authorized = domainValid && access?.admin === true;

  useEffect(() => {
    if (domainValid && !loading && !user && !authError) router.replace('/admin/login');
  }, [domainValid, loading, user, authError, router]);

  if (domainValid && !loading && !user && !authError) return null;

  const retry = () => {
    if (user) void loadAccountAccess(user, { force: true }).catch(() => {});
  };
  let content: ReactNode;

  if (authorized) {
    content = <AuthorizedAdmin.Provider value>
      {error && <div className="admin-access-notice" role="status">
        <p>No se pudieron actualizar tus permisos. Podés reintentar sin salir de esta sección.</p>
        <Button type="button" variant="outline" disabled={checking} onClick={retry}>Reintentar</Button>
      </div>}
      {children}
    </AuthorizedAdmin.Provider>;
  } else if (!domainValid || access) {
    content = <div className="admin-access-notice" role="alert">
      <div>
        <h1>Acceso denegado</h1>
        <p>{domainValid ? 'Tu cuenta no tiene acceso a Administración.' : 'Este dominio no está autorizado para Administración.'}</p>
      </div>
      {domainValid && <Button variant="outline" asChild><Link href="/admin/login">Volver al acceso de BAFT</Link></Button>}
    </div>;
  } else if (authError || error) {
    content = <div className="admin-access-notice" role="status">
      <p>{authError ?? 'No pudimos comprobar tu acceso. Reintentá desde esta sección.'}</p>
      <Button type="button" variant="outline" disabled={checking}
        onClick={authError ? () => window.location.reload() : retry}>Reintentar</Button>
    </div>;
  } else {
    content = <div className="admin-content-placeholder" role="status" aria-label="Cargando contenido">
      <span /><span /><span />
    </div>;
  }

  return <AdminLayout canOpenTabs={authorized} canAccessVendor={authorized && access.vendor}>{content}</AdminLayout>;
}
