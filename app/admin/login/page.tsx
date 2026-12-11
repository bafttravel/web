'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { sendEmailVerification, signInWithEmailAndPassword, type User } from 'firebase/auth';
import { operationsFetch } from '@/lib/operations/client';
import {
  AlertTriangle,
  Check,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Mail,
  ShieldCheck,
} from 'lucide-react';
import { toast } from 'sonner';
import { getAuthInstance } from '@/lib/firebase';
import { useAuth } from '@/hooks/useAuth';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import AuthPortalShell from '@/components/auth/AuthPortalShell';
import VendorPasswordChange from '@/components/auth/VendorPasswordChange';
import { SessionManager } from '@/lib/auth/sessionManager';
import { configureAuthPersistence, validateAdminDomain } from '@/lib/auth/authConfig';
import { VendorApiError } from '@/lib/vendor-client';
import { loadAccountAccess } from '@/lib/auth/access-client';
import type { AccountAccess } from '@/lib/auth/access';

type ViewState = 'login' | 'recover' | 'recover-success';

export default function LoginPage() {
  const router = useRouter();
  const { user } = useAuth();
  const [sessionManager] = useState(() => SessionManager.getInstance());

  const [email, setEmail] = useState('');
  const address = email.trim().toLowerCase();
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [capsLock, setCapsLock] = useState(false);
  const [loading, setLoading] = useState(false);
  const [domainAllowed, setDomainAllowed] = useState(true);

  const [isBlocked, setIsBlocked] = useState(false);
  const [blockTimeRemaining, setBlockTimeRemaining] = useState(0);
  const [lastAttemptTime, setLastAttemptTime] = useState(0);

  const [view, setView] = useState<ViewState>('login');
  const [recoveryLoading, setRecoveryLoading] = useState(false);
  const [passwordChange, setPasswordChange] = useState<{ user: User; vendorId: string } | null>(null);
  const [access, setAccess] = useState<AccountAccess | null>(null);
  const [accessError, setAccessError] = useState('');
  const [reloadAccess, setReloadAccess] = useState(0);
  const [sendingVerification, setSendingVerification] = useState(false);

  useEffect(() => {
    if (!user || loading || view !== 'login' || access?.uid === user.uid) return;
    let cancelled = false;
    loadAccountAccess(user)
      .then((result) => { if (!cancelled) { setAccess(result); setAccessError(''); } })
      .catch((error) => { if (!cancelled) setAccessError(error instanceof Error ? error.message : 'No se pudieron consultar tus accesos.'); });
    return () => { cancelled = true; };
  }, [user, loading, view, access?.uid, reloadAccess]);

  useEffect(() => {
    const allowed = validateAdminDomain();
    setDomainAllowed(allowed);
    if (!allowed) {
      toast.error('Acceso no autorizado', {
        description: 'Este dominio no está autorizado para el panel admin.',
      });
    }
  }, []);

  useEffect(() => {
    const checkBlockStatus = () => {
      const blocked = sessionManager.isUserBlocked(address);
      setIsBlocked(blocked);
      if (blocked) {
        setBlockTimeRemaining(sessionManager.getBlockTimeRemaining(address));
      }
    };

    checkBlockStatus();

    let interval: NodeJS.Timeout | undefined;
    if (isBlocked && blockTimeRemaining > 0) {
      interval = setInterval(() => {
        const remaining = sessionManager.getBlockTimeRemaining(address);
        setBlockTimeRemaining(remaining);
        if (remaining <= 0) {
          setIsBlocked(false);
          setBlockTimeRemaining(0);
        }
      }, 1000);
    }

    return () => {
      if (interval) clearInterval(interval);
    };
  }, [blockTimeRemaining, address, isBlocked, sessionManager]);

  const canInteract = domainAllowed && !isBlocked && !loading;
  const backToLogin = () => setView('login');

  const handleLogin = async (event: React.FormEvent) => {
    event.preventDefault();

    if (!domainAllowed) {
      toast.error('Dominio no autorizado');
      return;
    }

    if (isBlocked) {
      const minutes = Math.ceil(blockTimeRemaining / 60000);
      toast.error('Cuenta temporalmente bloqueada', {
        description: `Intentá de nuevo en ${minutes} minuto(s).`,
      });
      return;
    }

    const now = Date.now();
    if (lastAttemptTime > 0 && now - lastAttemptTime < 3000) {
      toast.warning('Esperá un momento', {
        description: 'Debes esperar unos segundos entre intentos.',
      });
      return;
    }

    setLastAttemptTime(now);
    setLoading(true);

    try {
      const auth = getAuthInstance();
      await configureAuthPersistence(auth, rememberMe);
      const userCredential = await signInWithEmailAndPassword(auth, address, password);
      const account = userCredential.user;
      sessionManager.recordLoginAttempt(address, true);
      sessionManager.clearLoginAttempts(address);
      sessionManager.createSession(account, rememberMe);
      setPassword('');
      const granted = await loadAccountAccess(account).catch((error) => {
        setAccessError(error instanceof Error ? error.message : 'No se pudieron consultar tus accesos.');
        return null;
      });
      if (!granted) return;
      setAccess(granted);
      setAccessError('');
      if (granted.admin) {
        await operationsFetch('/api/admin/auditoria/sesion', { method: 'POST', body: JSON.stringify({ action: 'login' }) },
          () => account.getIdToken()).catch((error) => console.error('[auditoria] inicio de sesión', error));
      }
      toast.success('Sesión iniciada');
    } catch (error) {
      sessionManager.recordLoginAttempt(address, false);

      let description = 'Verificá tus credenciales.';
      if (error instanceof VendorApiError) {
        description = error.status === 403 ? 'Tu cuenta no tiene habilitado el acceso.' : error.message;
      } else if (error && typeof error === 'object' && 'code' in error) {
        switch ((error as { code: string }).code) {
          case 'auth/invalid-credential':
          case 'auth/user-not-found':
          case 'auth/wrong-password':
            description = 'Email o contraseña incorrectos.';
            break;
          case 'auth/too-many-requests':
            description = 'Demasiados intentos. Esperá unos minutos.';
            break;
          case 'auth/user-disabled':
            description = 'Tu cuenta se encuentra deshabilitada.';
            break;
          case 'auth/network-request-failed':
            description = 'No pudimos conectarnos. Revisá tu internet.';
            break;
          default:
            description = 'No se pudo iniciar sesión.';
        }
      }

      toast.error('Error al iniciar sesión', { description });

      const nowBlocked = sessionManager.isUserBlocked(address);
      if (nowBlocked) {
        const remaining = sessionManager.getBlockTimeRemaining(address);
        setIsBlocked(true);
        setBlockTimeRemaining(remaining);
        toast.warning('Cuenta bloqueada temporalmente', {
          description: `Intentá nuevamente en ${Math.ceil(remaining / 60000)} minuto(s).`,
        });
      }
    } finally {
      setLoading(false);
    }
  };

  const handleStartRecovery = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!domainAllowed) return;
    setRecoveryLoading(true);
    try {
      const response = await fetch('/api/auth/password-recovery/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: address }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.ok) throw new Error(data?.error || 'No se pudo solicitar el enlace.');
      setView('recover-success');
    } catch (error) {
      toast.error('No se pudo solicitar el enlace', {
        description: error instanceof Error ? error.message : 'Probá nuevamente.',
      });
    } finally {
      setRecoveryLoading(false);
    }
  };

  const renderLogin = () => (
    <form onSubmit={handleLogin} className="space-y-5">
      {isBlocked ? (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p className="font-semibold">Acceso bloqueado temporalmente</p>
            <p className="mt-1 text-amber-800">
              Esperá {Math.max(1, Math.ceil(blockTimeRemaining / 60000))} minuto(s) antes de volver a intentar.
            </p>
          </div>
        </div>
      ) : null}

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
            placeholder="Ingresá tu correo"
            autoComplete="email"
            required
            disabled={!domainAllowed || loading}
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
            required
            disabled={!canInteract}
            className="h-12 rounded-2xl border-[#D6DEEC] bg-white px-11 pr-11 text-[15px] shadow-none"
          />
          <button
            type="button"
            aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
            onClick={() => setShowPassword((value) => !value)}
            disabled={!canInteract}
            className="absolute right-2 top-1/2 -translate-y-1/2 rounded-xl p-2 text-[#7F8AA5] transition hover:bg-[#F2F5FB] hover:text-[#223460]"
          >
            {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          </button>
        </div>
        {capsLock ? (
          <p className="text-xs text-amber-700">Bloq Mayús activado.</p>
        ) : null}
      </div>

      <div className="flex items-center justify-between gap-3 text-sm">
        <label className="inline-flex items-center gap-2 text-[#50607F]">
          <Checkbox
            checked={rememberMe}
            onCheckedChange={(checked) => setRememberMe(Boolean(checked))}
            disabled={!canInteract}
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
        disabled={!canInteract}
        className="h-12 w-full rounded-2xl bg-[linear-gradient(135deg,#0F1F52_0%,#0B2F7D_100%)] text-sm font-semibold text-white shadow-[0_14px_30px_rgba(15,31,82,0.26)] transition hover:opacity-95"
      >
        {loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
        Iniciar sesión
      </Button>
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
            placeholder="Ingresá tu correo"
            required
            disabled={recoveryLoading || !domainAllowed}
            className="h-12 rounded-2xl border-[#D6DEEC] bg-white px-11 text-[15px] shadow-none"
          />
        </div>
      </div>

      <Button
        type="submit"
        disabled={recoveryLoading || !domainAllowed}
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
        Si el correo corresponde a una cuenta activa, vas a recibir un enlace para elegir otra contraseña.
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

  if (passwordChange) {
    return <VendorPasswordChange
      user={passwordChange.user}
      vendorId={passwordChange.vendorId}
      onComplete={() => { toast.success('Contraseña actualizada'); router.replace('/vendedor'); }}
      onCancel={async () => setPasswordChange(null)}
    />;
  }

  if (user && view === 'login') {
    const current = access?.uid === user.uid ? access : null;
    return <AuthPortalShell
      roleLabel="BAFT" title="Elegí un panel"
      subtitle={user.email || 'Accesos de tu cuenta'}
      icon={<ShieldCheck className="h-9 w-9" />}
    >
      <div className="space-y-3">
        {!current && (accessError
          ? <><p role="alert">{accessError}</p><Button type="button" variant="outline" className="w-full"
            onClick={() => { setAccessError(''); setReloadAccess((value) => value + 1); }}>Reintentar</Button></>
          : <p role="status">Consultando tus accesos…</p>)}
        {current?.needsSuperAdminVerification && <div className="space-y-2">
          <p>Verificá el correo de tu cuenta para activar el rol Superadministrador.</p>
          <Button type="button" variant="outline" className="w-full" disabled={sendingVerification} onClick={() => {
            setSendingVerification(true);
            void sendEmailVerification(user).then(() => toast.success('Enlace de verificación enviado'))
              .catch(() => toast.error('No se pudo enviar el enlace. Intentá más tarde.'))
              .finally(() => setSendingVerification(false));
          }}>Enviar enlace de verificación</Button>
          <Button type="button" variant="ghost" className="w-full" onClick={() => {
            setAccess(null);
            setAccessError('');
            setReloadAccess((value) => value + 1);
          }}>Ya verifiqué mi correo</Button>
        </div>}
        {current?.superAdmin && <p className="text-sm font-semibold text-[#24335B]">Superadministrador</p>}
        {current?.admin && domainAllowed && <Button asChild className="w-full"><Link href="/admin">Administración</Link></Button>}
        {current?.vendor && (current.passwordChangeVendorId
          ? <Button type="button" variant="outline" className="w-full"
            onClick={() => setPasswordChange({ user, vendorId: current.passwordChangeVendorId! })}>Vendedores</Button>
          : <Button asChild variant="outline" className="w-full"><Link href="/vendedor">Vendedores</Link></Button>)}
        {current && !current.admin && !current.vendor && !current.needsSuperAdminVerification &&
          <p>Tu cuenta todavía no tiene un rol asignado. Contactá a un administrador.</p>}
        <Button type="button" variant="ghost" className="w-full" onClick={() => {
          void getAuthInstance().signOut().then(() => {
            sessionManager.clearSession();
            setAccess(null);
            setAccessError('');
          }).catch(() => toast.error('No se pudo cerrar la sesión.'));
        }}>Cerrar sesión</Button>
      </div>
    </AuthPortalShell>;
  }

  if (view === 'recover') {
    return (
      <AuthPortalShell
        roleLabel="BAFT"
        title="Recuperar contraseña"
        subtitle="Ingresá el email que usás para entrar al panel."
        icon={<ShieldCheck className="h-9 w-9" />}
        backLabel="Volver al login"
        onBack={recoveryLoading ? undefined : backToLogin}
      >
        {renderRecovery()}
      </AuthPortalShell>
    );
  }

  if (view === 'recover-success') {
    return (
      <AuthPortalShell
        roleLabel="BAFT"
        title="Revisá tu correo"
        subtitle="El enlace de recuperación es temporal y de un solo uso."
        icon={<Check className="h-9 w-9" />}
        status="success"
      >
        {renderRecoverSuccess()}
      </AuthPortalShell>
    );
  }

  return (
    <AuthPortalShell
      roleLabel="BAFT"
      title="Ingresar a BAFT"
      subtitle="Ingresá con tu cuenta de administración o de vendedor."
      icon={<ShieldCheck className="h-9 w-9" />}
    >
      {renderLogin()}
    </AuthPortalShell>
  );
}
