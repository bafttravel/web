'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { doc, updateDoc } from 'firebase/firestore';
import { signInWithEmailAndPassword, updatePassword } from 'firebase/auth';
import {
  Check,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  ShieldCheck,
  AlertTriangle,
} from 'lucide-react';
import { toast } from 'sonner';
import { db, getAuthInstance } from '@/lib/firebase';
import { useAuth } from '@/hooks/useAuth';
import { configureAuthPersistence } from '@/lib/auth/authConfig';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import AuthPortalShell from '@/components/auth/AuthPortalShell';
import { validatePasswordStrength } from '@/lib/auth/password-recovery';
import { VendorApiError, vendorFetch } from '@/lib/vendor-client';
import type { VendorProfile } from '@/components/vendor/VendorContext';

type ViewState = 'login' | 'recover' | 'recover-success';

export default function VendorLoginPage() {
  const router = useRouter();
  const { user } = useAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const [loading, setLoading] = useState(false);

  const [view, setView] = useState<ViewState>('login');
  const [recoveryLoading, setRecoveryLoading] = useState(false);

  const [mustChangeOpen, setMustChangeOpen] = useState(false);
  const [mustChangePasswordValue, setMustChangePasswordValue] = useState('');
  const [mustChangePasswordConfirm, setMustChangePasswordConfirm] = useState('');
  const [vendorDocId, setVendorDocId] = useState<string | null>(null);

  const mustChangePasswordHint = useMemo(
    () => validatePasswordStrength(mustChangePasswordValue),
    [mustChangePasswordValue]
  );

  useEffect(() => {
    if (!user || loading || view !== 'login') return;
    let cancelled = false;
    vendorFetch<{ vendor: VendorProfile }>(user, '/api/vendor/me').then(({ vendor }) => {
      if (cancelled) return;
      if (vendor.mustChangePassword) {
        setVendorDocId(vendor.id);
        setMustChangeOpen(true);
      } else {
        router.replace('/vendedor');
      }
    }).catch(() => null);
    return () => { cancelled = true; };
  }, [router, user, loading, view]);

  const backToLogin = () => setView('login');

  const handleLogin = async (event: React.FormEvent) => {
    event.preventDefault();
    setLoading(true);
    try {
      const auth = getAuthInstance();
      await configureAuthPersistence(auth, rememberMe);
      const { user } = await signInWithEmailAndPassword(auth, email.trim(), password);
      const { vendor } = await vendorFetch<{ vendor: VendorProfile }>(user, '/api/vendor/me');

      setVendorDocId(vendor.id);
      if (vendor.mustChangePassword) {
        setMustChangeOpen(true);
        toast.message('Necesitás actualizar tu contraseña para continuar.');
        return;
      }

      toast.success('Sesión iniciada');
      router.replace('/vendedor');
    } catch (error) {
      let description = 'No se pudo iniciar sesión.';
      if (error instanceof VendorApiError) {
        await getAuthInstance().signOut().catch(() => null);
        description = error.status === 403 ? 'No estás autorizado como vendedor.' : error.message;
      } else if (error && typeof error === 'object' && 'code' in error) {
        switch ((error as { code: string }).code) {
          case 'auth/invalid-credential':
          case 'auth/user-not-found':
          case 'auth/wrong-password':
            description = 'Email o contraseña incorrectos.';
            break;
          case 'auth/user-disabled':
            description = 'La cuenta está deshabilitada.';
            break;
          case 'auth/network-request-failed':
            description = 'No pudimos conectarnos. Revisá tu internet.';
            break;
        }
      }
      toast.error(description);
    } finally {
      setLoading(false);
    }
  };

  const handleStartRecovery = async (event: React.FormEvent) => {
    event.preventDefault();
    setRecoveryLoading(true);
    try {
      const response = await fetch('/api/vendor/password-reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim() }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.ok) throw new Error('No se pudo solicitar el enlace.');
      setView('recover-success');
    } catch {
      toast.error('No se pudo solicitar el enlace. Intentá nuevamente.');
    } finally {
      setRecoveryLoading(false);
    }
  };

  const handleMustChangePassword = async () => {
    if (mustChangePasswordValue !== mustChangePasswordConfirm) {
      toast.error('Las contraseñas no coinciden.');
      return;
    }
    if (mustChangePasswordHint) {
      toast.error(mustChangePasswordHint);
      return;
    }

    try {
      const auth = getAuthInstance();
      if (!auth.currentUser) {
        toast.error('La sesión ya no está disponible.');
        return;
      }
      await updatePassword(auth.currentUser, mustChangePasswordValue);
      if (vendorDocId) {
        await updateDoc(doc(db, 'vendors', vendorDocId), { mustChangePassword: false });
      }
      setMustChangeOpen(false);
      setMustChangePasswordValue('');
      setMustChangePasswordConfirm('');
      toast.success('Contraseña actualizada');
      router.replace('/vendedor');
    } catch {
      toast.error('No se pudo actualizar la contraseña.');
    }
  };

  const renderLogin = () => (
    <form onSubmit={handleLogin} className="space-y-5">
      <div className="space-y-2">
        <Label htmlFor="email" className="text-sm font-semibold text-[#24335B]">
          Email
        </Label>
        <div className="relative">
          <Mail className="pointer-events-none absolute right-4 top-1/2 h-4 w-4 -translate-y-1/2 text-[#7F8AA5]" />
          <Input
            id="email"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="Ingresá tu email"
            autoComplete="email"
            disabled={loading}
            className="h-12 rounded-2xl border-[#D6DEEC] bg-white px-4 pr-11 text-[15px] shadow-none"
          />
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="password" className="text-sm font-semibold text-[#24335B]">
          Contraseña
        </Label>
        <div className="relative">
          <KeyRound className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-[#7F8AA5]" />
          <Input
            id="password"
            type={showPassword ? 'text' : 'password'}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            onKeyDown={(event) => setCapsLock((event as any).getModifierState?.('CapsLock') ?? false)}
            onKeyUp={(event) => setCapsLock((event as any).getModifierState?.('CapsLock') ?? false)}
            placeholder="Ingresá tu contraseña"
            autoComplete="current-password"
            disabled={loading}
            className="h-12 rounded-2xl border-[#D6DEEC] bg-white px-11 pr-11 text-[15px] shadow-none"
          />
          <button
            type="button"
            aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
            onClick={() => setShowPassword((value) => !value)}
            disabled={loading}
            className="absolute right-2 top-1/2 -translate-y-1/2 rounded-xl p-2 text-[#7F8AA5] transition hover:bg-[#F2F5FB] hover:text-[#223460]"
          >
            {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          </button>
        </div>
        {capsLock ? <p className="text-xs text-amber-700">Bloq Mayús activado.</p> : null}
      </div>

      <div className="flex items-center justify-between gap-3 text-sm">
        <label className="inline-flex items-center gap-2 text-[#50607F]">
          <Checkbox
            checked={rememberMe}
            onCheckedChange={(checked) => setRememberMe(Boolean(checked))}
            disabled={loading}
            className="border-[#C7D2E5] data-[state=checked]:border-[#0F1F52] data-[state=checked]:bg-[#0F1F52]"
          />
          Recordarme
        </label>

        <button
          type="button"
          onClick={() => { setPassword(''); setView('recover'); }}
          className="font-medium text-[#2354E6] transition hover:text-[#1639A8]"
        >
          ¿Olvidaste tu contraseña?
        </button>
      </div>

      <Button
        type="submit"
        disabled={loading}
        className="h-12 w-full rounded-2xl bg-[linear-gradient(135deg,#0F1F52_0%,#0B2F7D_100%)] text-sm font-semibold text-white shadow-[0_14px_30px_rgba(15,31,82,0.26)] transition hover:opacity-95"
      >
        {loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
        Iniciar sesión
      </Button>
      <Link href="/vendedor/login/dni" className="block text-center text-sm font-medium text-[#2354E6]">Ingresar con DNI</Link>
    </form>
  );

  const renderRecovery = () => (
    <form onSubmit={handleStartRecovery} className="space-y-5">
      <div className="space-y-2">
        <Label htmlFor="recovery-email" className="text-sm font-semibold text-[#24335B]">
          Email de tu cuenta
        </Label>
        <div className="relative">
          <Mail className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-[#7F8AA5]" />
          <Input
            id="recovery-email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="Ingresá tu email"
            disabled={recoveryLoading}
            required
            className="h-12 rounded-2xl border-[#D6DEEC] bg-white px-11 text-[15px] shadow-none"
          />
        </div>
      </div>

      <Button
        type="submit"
        disabled={recoveryLoading}
        className="h-12 w-full rounded-2xl bg-[linear-gradient(135deg,#0F1F52_0%,#0B2F7D_100%)] text-sm font-semibold text-white shadow-[0_14px_30px_rgba(15,31,82,0.26)] transition hover:opacity-95"
      >
        {recoveryLoading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
        Solicitar enlace
      </Button>
    </form>
  );

  const renderRecoverSuccess = () => (
    <div className="space-y-5">
      <div className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-4 text-sm text-emerald-900">
        Si el email corresponde a una cuenta activa, vas a recibir un enlace para elegir una nueva contraseña.
      </div>
      <Button
        type="button"
        onClick={backToLogin}
        className="h-12 w-full rounded-2xl bg-[linear-gradient(135deg,#0F1F52_0%,#0B2F7D_100%)] text-sm font-semibold text-white shadow-[0_14px_30px_rgba(15,31,82,0.26)] transition hover:opacity-95"
      >
        Volver al inicio de sesión
      </Button>
    </div>
  );

  return (
    <>
      {view === 'login' ? (
        <AuthPortalShell
          roleLabel="Portal de Vendedores"
          title="Panel Vendedor"
          subtitle="Ingresá a tu cuenta para gestionar reservas, ventas y seguimiento comercial."
          icon={<ShieldCheck className="h-9 w-9" />}
        >
          {renderLogin()}
        </AuthPortalShell>
      ) : view === 'recover' ? (
        <AuthPortalShell
          roleLabel="Portal de Vendedores"
          title="Recuperar contraseña"
          subtitle="Ingresá el email que usás para iniciar sesión."
          icon={<ShieldCheck className="h-9 w-9" />}
          backLabel="Volver al login"
          onBack={recoveryLoading ? undefined : backToLogin}
        >
          {renderRecovery()}
        </AuthPortalShell>
      ) : (
        <AuthPortalShell
          roleLabel="Portal de Vendedores"
          title="Revisá tu correo"
          subtitle="El enlace de recuperación es temporal y de un solo uso."
          icon={<Check className="h-9 w-9" />}
          status="success"
        >
          {renderRecoverSuccess()}
        </AuthPortalShell>
      )}

      <Dialog open={mustChangeOpen} onOpenChange={(open) => !open || setMustChangeOpen(open)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Lock className="h-4 w-4" />
              Actualizá tu contraseña
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              Esta cuenta tiene una contraseña temporal. Definí una nueva para continuar.
            </div>
            <div className="space-y-2">
              <Label htmlFor="mustChangePasswordValue">Nueva contraseña</Label>
              <Input
                id="mustChangePasswordValue"
                type="password"
                value={mustChangePasswordValue}
                onChange={(event) => setMustChangePasswordValue(event.target.value)}
                placeholder="Ingresá una nueva contraseña"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="mustChangePasswordConfirm">Confirmar contraseña</Label>
              <Input
                id="mustChangePasswordConfirm"
                type="password"
                value={mustChangePasswordConfirm}
                onChange={(event) => setMustChangePasswordConfirm(event.target.value)}
                placeholder="Repetí la contraseña"
              />
            </div>
            {mustChangePasswordValue ? (
              <div className="text-xs text-[#5E6B88]">
                {mustChangePasswordHint ?? 'La contraseña cumple con los requisitos.'}
              </div>
            ) : null}
            {capsLock ? (
              <div className="flex items-center gap-2 text-xs text-amber-700">
                <AlertTriangle className="h-3.5 w-3.5" />
                Bloq Mayús activado.
              </div>
            ) : null}
          </div>
          <DialogFooter>
            <Button onClick={handleMustChangePassword} className="gap-2">
              Guardar y continuar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
