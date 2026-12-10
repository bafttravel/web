export function normalizeDni(value: unknown): string {
  return String(value ?? '').replace(/\D+/g, '').trim();
}

export function validatePasswordStrength(password: string): string | null {
  const value = String(password ?? '');
  if (value.length < 8) return 'La contraseña debe tener al menos 8 caracteres.';
  if (!/[A-Z]/.test(value)) return 'La contraseña debe incluir al menos una mayúscula.';
  if (!/[a-z]/.test(value)) return 'La contraseña debe incluir al menos una minúscula.';
  if (!/[0-9]/.test(value)) return 'La contraseña debe incluir al menos un número.';
  if (!/[^A-Za-z0-9]/.test(value)) return 'La contraseña debe incluir al menos un símbolo.';
  return null;
}
