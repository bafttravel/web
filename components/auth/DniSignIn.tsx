'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { signInWithCustomToken } from 'firebase/auth';
import { ShieldCheck } from 'lucide-react';
import AuthPortalShell from '@/components/auth/AuthPortalShell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { configureAuthPersistence, validateAdminDomain } from '@/lib/auth/authConfig';
import { SessionManager } from '@/lib/auth/sessionManager';
import { getAuthInstance } from '@/lib/firebase';
import { ADMIN_EMAIL } from '@/lib/constants';

export default function DniSignIn({ role }: { role: 'auto' | 'vendor' }) {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [dni, setDni] = useState('');
  const [token, setToken] = useState('');
  const [pending, setPending] = useState(true);
  const [requested, setRequested] = useState(false);
  const [error, setError] = useState('');
  const loginPath = role === 'auto' ? '/admin/login' : '/vendedor/login';

  useEffect(() => {
    const fragment = window.location.hash.slice(1);
    if (fragment) {
      setToken(fragment);
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    }
    setPending(false);
  }, []);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (role === 'auto' && email.trim().toLowerCase() === ADMIN_EMAIL && !validateAdminDomain()) {
      setError('Este dominio no está autorizado para el panel administrador.');
      return;
    }
    setPending(true);
    setError('');
    try {
      const payload = token
        ? { action: 'confirm', role, email, token }
        : { action: 'request', role, email, dni };
      const response = await fetch('/api/auth/dni-login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'No se pudo continuar.');
      if (token) {
        if (data.role !== 'admin' && data.role !== 'vendor') throw new Error('No se pudo identificar el portal de la cuenta.');
        const auth = getAuthInstance();
        await configureAuthPersistence(auth);
        const sessions = SessionManager.getInstance();
        sessions.clearSession();
        const { user } = await signInWithCustomToken(auth, data.customToken);
        sessions.createSession(user, true);
        router.replace(data.role === 'admin' ? '/admin' : '/vendedor');
      } else {
        setDni('');
        setRequested(true);
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'No se pudo continuar.');
    } finally {
      setPending(false);
    }
  }

  return <AuthPortalShell
    roleLabel={role === 'auto' ? 'BAFT' : 'Portal de Vendedores'}
    title={requested ? 'Revisá tu correo' : token ? 'Confirmá tu ingreso' : 'Ingresar con DNI'}
    subtitle={requested ? 'Si los datos coinciden, vas a recibir un enlace de un solo uso.' :
      token ? 'Ingresá el correo de la cuenta que solicitó el enlace.' : 'Ingresá tu email y tu DNI. Vas a confirmar el acceso por correo.'}
    icon={<ShieldCheck className="h-9 w-9" />}
  >
    {!requested && <form className="space-y-5" onSubmit={submit}>
      <div className="space-y-2">
        <Label htmlFor="dni-login-email">Email de tu cuenta</Label>
        <Input id="dni-login-email" type="email" autoComplete="email" required maxLength={254}
          value={email} disabled={pending} onChange={(event) => setEmail(event.target.value)} />
      </div>
      {!token && <div className="space-y-2">
        <Label htmlFor="dni-login-document">DNI</Label>
        <Input id="dni-login-document" type="password" autoComplete="off" required maxLength={200}
          value={dni} disabled={pending} onChange={(event) => setDni(event.target.value)} />
      </div>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <Button type="submit" className="w-full" disabled={pending}>{token ? 'Confirmar ingreso' : 'Enviar enlace'}</Button>
    </form>}
    <Link href={loginPath} className="mt-4 block text-center text-sm font-medium text-blue-700">Volver al inicio de sesión</Link>
  </AuthPortalShell>;
}
