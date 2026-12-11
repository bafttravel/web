'use client';

import { useState, type FormEvent } from 'react';
import { updatePassword, type User } from 'firebase/auth';
import { doc, updateDoc } from 'firebase/firestore';
import { Lock } from 'lucide-react';
import AuthPortalShell from '@/components/auth/AuthPortalShell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { validatePasswordStrength } from '@/lib/auth/password-recovery';
import { db, getAuthInstance } from '@/lib/firebase';

export default function VendorPasswordChange({
  user, vendorId, onComplete, onCancel,
}: { user: User; vendorId: string; onComplete: () => void; onCancel: () => Promise<void> }) {
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const invalid = validatePasswordStrength(password);
    if (invalid || password !== confirmation) {
      setError(invalid ?? 'Las contraseñas no coinciden.');
      return;
    }

    setError('');
    setPending(true);
    try {
      if (getAuthInstance().currentUser?.uid !== user.uid) {
        setError('La sesión ya no está disponible. Volvé al inicio de sesión.');
        return;
      }
      await updatePassword(user, password);
      await updateDoc(doc(db, 'vendors', vendorId), { mustChangePassword: false });
      onComplete();
    } catch {
      setError('No se pudo actualizar la contraseña. Si tu sesión venció, volvé a ingresar.');
    } finally {
      setPending(false);
    }
  }

  return <AuthPortalShell
    roleLabel="Portal de Vendedores"
    title="Actualizá tu contraseña"
    subtitle="La clave de esta cuenta es temporal. Elegí una nueva contraseña para continuar."
    icon={<Lock className="h-9 w-9" />}
    backLabel="Volver al inicio de sesión"
    onBack={pending ? undefined : () => void onCancel().catch(() => setError('No se pudo cerrar la sesión.'))}
  >
    <form onSubmit={save} className="space-y-5">
      <div className="space-y-2">
        <Label htmlFor="new-password">Nueva contraseña</Label>
        <Input id="new-password" type="password" autoComplete="new-password" required disabled={pending}
          value={password} onChange={(event) => setPassword(event.target.value)} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="confirm-password">Confirmar contraseña</Label>
        <Input id="confirm-password" type="password" autoComplete="new-password" required disabled={pending}
          value={confirmation} onChange={(event) => setConfirmation(event.target.value)} />
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <Button type="submit" className="w-full" disabled={pending}>Guardar y continuar</Button>
    </form>
  </AuthPortalShell>;
}
