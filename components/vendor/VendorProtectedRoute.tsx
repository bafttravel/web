'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/hooks/useAuth';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { VendorApiError, vendorFetch } from '@/lib/vendor-client';
import VendorPasswordChange from '@/components/auth/VendorPasswordChange';
import { VendorContextProvider, type VendorProfile } from '@/components/vendor/VendorContext';

export default function VendorProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, loading, logout } = useAuth();
  const router = useRouter();
  const [sessionProfile, setSessionProfile] = useState<{ uid: string; profile: VendorProfile } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);
  const profile = sessionProfile?.uid === user?.uid ? sessionProfile?.profile : null;

  useEffect(() => {
    if (loading) return;
    if (!user) {
      router.replace('/admin/login');
      return;
    }
    let cancelled = false;
    (async () => {
      setChecking(true);
      try {
        const data = await vendorFetch<{ vendor: VendorProfile }>(user, '/api/vendor/me');
        if (cancelled) return;
        setSessionProfile({ uid: user.uid, profile: data.vendor });
        setError(null);
      } catch (e) {
        if (cancelled) return;
        if (e instanceof VendorApiError && (e.status === 401 || e.status === 403)) {
          router.replace('/admin/login');
          return;
        }
        setError(e instanceof Error ? e.message : 'No pudimos verificar tu acceso');
      } finally {
        if (!cancelled) setChecking(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loading, user, router]);

  if (loading || checking) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gray-50">
        <div className="flex items-center gap-3 rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm font-medium text-gray-700 shadow-sm">
          <Loader2 className="h-4 w-4 animate-spin text-primary" />
          Verificando acceso...
        </div>
      </div>
    );
  }
  if (error) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gray-50 p-6">
        <div className="max-w-sm rounded-xl border border-rose-200 bg-white p-5 text-center shadow-sm">
          <p className="text-sm font-medium text-rose-700">{error}</p>
          <button className="mt-3 text-sm font-medium text-gray-700 underline" onClick={() => window.location.reload()}>
            Reintentar
          </button>
        </div>
      </div>
    );
  }
  if (!user || !profile) return null;
  if (profile.mustChangePassword) {
    return <VendorPasswordChange
      user={user}
      vendorId={profile.id}
      onComplete={() => {
        setSessionProfile({ uid: user.uid, profile: { ...profile, mustChangePassword: false } });
        toast.success('Contraseña actualizada');
      }}
      onCancel={async () => {
        try {
          await logout();
          router.replace('/admin/login');
        } catch {
          toast.error('No se pudo cerrar la sesión. Intentá nuevamente.');
        }
      }}
    />;
  }
  return <VendorContextProvider value={profile}>{children}</VendorContextProvider>;
}
