type Scope = 'per_person' | 'per_booking';

const spanishScopeLabels = { per_person: 'por pasajero', per_booking: 'por reserva' };

export function formatReservationExtras(
  selectedExtras: unknown,
  scopeLabels: Record<Scope, string> = spanishScopeLabels,
): string[] {
  if (!Array.isArray(selectedExtras)) return [];

  const extras: string[] = [];
  for (const entry of selectedExtras) {
    if (!entry || typeof entry !== 'object') continue;
    const { label: storedLabel, scope: storedScope, perPerson } = entry as { label?: unknown; scope?: unknown; perPerson?: unknown };
    if (typeof storedLabel !== 'string') continue;
    const label = storedLabel.replace(/[\s\p{Cc}]+/gu, ' ').trim();
    if (!label) continue;

    const scope = storedScope === 'per_person' || storedScope === 'per_booking' ? storedScope
      : perPerson === true ? 'per_person' : perPerson === false ? 'per_booking' : null;
    extras.push(scope ? `${label} (${scopeLabels[scope]})` : label);
  }
  return extras;
}
