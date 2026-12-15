'use client';

import AdminDatePicker from '@/components/admin/AdminDatePicker';
import CustomerEmailPreference from '@/components/admin/CustomerEmailPreference';

import { adminDateLabel } from '@/lib/admin/dates';

import type { Reservation } from '@/components/landing-reserva/types';

import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';

import { Users } from 'lucide-react';
import { Panel } from './Workspace';
import { Purchases } from './Details';

import { getCountryByName } from '@/lib/countries';

import { type CustomerEditDraft, argentinaToday } from './model';

export function PassengerDetails({
  reserva,
  otherPurchases,
  showCustomerEditor,
  customerDraft,
  setCustomerDraft,
  customerPassengersDraft,
  setCustomerPassengersDraft,
  savingChanges,
}: {
  reserva: Reservation;
  otherPurchases: Reservation[];
  showCustomerEditor: boolean;
  savingChanges: boolean;
  customerDraft: CustomerEditDraft;
  setCustomerDraft: React.Dispatch<React.SetStateAction<CustomerEditDraft>>;
  customerPassengersDraft: Record<string, unknown>[];
  setCustomerPassengersDraft: React.Dispatch<React.SetStateAction<Record<string, unknown>[]>>;
}) {
  const manual = reserva.createdByAdmin === true || reserva.paymentMethod === 'admin';

  const r = reserva as Reservation & Record<string, unknown>;
  const travelers: Array<Record<string, unknown>> = Array.isArray(r.passengerDetails)
    ? (r.passengerDetails as unknown as Array<Record<string, unknown>>)
    : [];
  const country = reserva.customerCountry ? getCountryByName(reserva.customerCountry) : null;

  return (
    <>
      {' '}
      <Panel icon={Users} title="Cliente y pasajeros" hint="Los cambios se aplican solo a esta reserva.">
        {showCustomerEditor ? (
          <div className="mt-4 space-y-4">
            <div className="grid gap-3 rounded-xl bg-slate-50 p-4 sm:grid-cols-2">
              <label className="space-y-1 text-sm sm:col-span-2">
                Nombre y apellido
                <Input
                  value={customerDraft.customerName}
                  onChange={(e) => setCustomerDraft((draft) => ({ ...draft, customerName: e.target.value }))}
                  maxLength={120}
                  required={!manual}
                  disabled={savingChanges}
                />
              </label>
              <label className="space-y-1 text-sm">
                Email
                <Input
                  type="email"
                  value={customerDraft.customerEmail}
                  onChange={(e) => setCustomerDraft((draft) => ({ ...draft, customerEmail: e.target.value, whatsappOnly: false }))}
                  maxLength={200}
                  required={!manual}
                  disabled={savingChanges}
                />
              </label>
              <label className="space-y-1 text-sm">
                Teléfono
                <Input
                  type="tel"
                  autoComplete="tel"
                  placeholder="+54 9 …"
                  aria-describedby="reservation-phone-hint"
                  value={customerDraft.customerPhone}
                  onChange={(e) => setCustomerDraft((draft) => ({ ...draft, customerPhone: e.target.value }))}
                  maxLength={40}
                  disabled={savingChanges}
                />
                <span id="reservation-phone-hint" className="block text-xs text-slate-500">
                  Incluí el código de país para abrir el chat directo de WhatsApp.
                </span>
              </label>
              <div className="sm:col-span-2">
                <CustomerEmailPreference {...customerDraft} manual={manual} disabled={savingChanges}
                  onChange={whatsappOnly => setCustomerDraft(draft => ({ ...draft, whatsappOnly }))}/>
              </div>
              <label className="space-y-1 text-sm">
                País / nacionalidad
                <Input
                  value={customerDraft.customerCountry}
                  onChange={(e) => setCustomerDraft((draft) => ({ ...draft, customerCountry: e.target.value }))}
                  maxLength={80}
                  disabled={savingChanges}
                />
              </label>
              <label className="space-y-1 text-sm">
                Documento
                <Input
                  value={customerDraft.customerDocument}
                  onChange={(e) => setCustomerDraft((draft) => ({ ...draft, customerDocument: e.target.value }))}
                  maxLength={40}
                  disabled={savingChanges}
                />
              </label>
              <label className="space-y-1 text-sm">
                Fecha de nacimiento
                <AdminDatePicker
                  aria-label="Fecha de nacimiento del titular"
                  max={argentinaToday()}
                  value={customerDraft.customerBirthDate}
                  onValueChange={(customerBirthDate) => setCustomerDraft((draft) => ({ ...draft, customerBirthDate }))}
                  disabled={savingChanges}
                />
              </label>
              <label className="space-y-1 text-sm sm:col-span-2">
                Comentarios
                <Textarea
                  value={customerDraft.customerComments}
                  onChange={(e) => setCustomerDraft((draft) => ({ ...draft, customerComments: e.target.value }))}
                  maxLength={1000}
                  rows={2}
                  disabled={savingChanges}
                />
              </label>
            </div>
            {customerPassengersDraft.map((passenger, index) => (
              <fieldset key={index} className="grid gap-3 rounded-xl border border-slate-200 p-4 sm:grid-cols-2">
                <legend className="px-1 text-sm font-semibold text-slate-800">Pasajero {index + 2}</legend>
                <label className="space-y-1 text-sm">
                  Nombre
                  <Input
                    value={String(passenger.firstName ?? '')}
                    onChange={(e) =>
                      setCustomerPassengersDraft((items) =>
                        items.map((item, i) => (i === index ? { ...item, firstName: e.target.value } : item))
                      )
                    }
                    maxLength={80}
                    disabled={savingChanges}
                  />
                </label>
                <label className="space-y-1 text-sm">
                  Apellido
                  <Input
                    value={String(passenger.lastName ?? '')}
                    onChange={(e) =>
                      setCustomerPassengersDraft((items) =>
                        items.map((item, i) => (i === index ? { ...item, lastName: e.target.value } : item))
                      )
                    }
                    maxLength={80}
                    disabled={savingChanges}
                  />
                </label>
                <label className="space-y-1 text-sm">
                  Fecha de nacimiento
                  <AdminDatePicker
                    aria-label={`Fecha de nacimiento del acompañante ${index + 1}`}
                    max={argentinaToday()}
                    value={String(passenger.birthDate ?? '').slice(0, 10)}
                    onValueChange={(birthDate) =>
                      setCustomerPassengersDraft((items) => items.map((item, i) => (i === index ? { ...item, birthDate } : item)))
                    }
                    disabled={savingChanges}
                  />
                </label>
                <label className="space-y-1 text-sm">
                  Edad
                  <Input
                    type="number"
                    min="0"
                    max="120"
                    value={String(passenger.age ?? '')}
                    onChange={(e) =>
                      setCustomerPassengersDraft((items) =>
                        items.map((item, i) => (i === index ? { ...item, age: e.target.value } : item))
                      )
                    }
                    disabled={savingChanges}
                  />
                </label>
                <label className="space-y-1 text-sm">
                  Documento
                  <Input
                    value={String(passenger.document ?? '')}
                    onChange={(e) =>
                      setCustomerPassengersDraft((items) =>
                        items.map((item, i) => (i === index ? { ...item, document: e.target.value } : item))
                      )
                    }
                    maxLength={40}
                    disabled={savingChanges}
                  />
                </label>
                <label className="space-y-1 text-sm">
                  Teléfono
                  <Input
                    value={String(passenger.phone ?? '')}
                    onChange={(e) =>
                      setCustomerPassengersDraft((items) =>
                        items.map((item, i) => (i === index ? { ...item, phone: e.target.value } : item))
                      )
                    }
                    maxLength={40}
                    disabled={savingChanges}
                  />
                </label>
                <label className="space-y-1 text-sm">
                  Nacionalidad
                  <Input
                    value={String(passenger.nationality ?? '')}
                    onChange={(e) =>
                      setCustomerPassengersDraft((items) =>
                        items.map((item, i) => (i === index ? { ...item, nationality: e.target.value } : item))
                      )
                    }
                    maxLength={80}
                    disabled={savingChanges}
                  />
                </label>
                <label className="space-y-1 text-sm">
                  Dieta / alergias
                  <Input
                    value={String(passenger.diet ?? '')}
                    onChange={(e) =>
                      setCustomerPassengersDraft((items) =>
                        items.map((item, i) => (i === index ? { ...item, diet: e.target.value } : item))
                      )
                    }
                    maxLength={1000}
                    disabled={savingChanges}
                  />
                </label>
              </fieldset>
            ))}
          </div>
        ) : (
          <>
            <div className="rd-person">
              <span>
                {reserva.customerName
                  ?.split(' ')
                  .slice(0, 2)
                  .map((s) => s[0])
                  .join('') || '—'}
              </span>
              <div>
                <strong>{reserva.customerName || 'Sin nombre'}</strong>
                <p>
                  {[
                    reserva.people + (reserva.people === 1 ? ' pasajero' : ' pasajeros'),
                    country?.name || reserva.customerCountry,
                    reserva.customerDocument,
                    r.customerBirthDate ? adminDateLabel(r.customerBirthDate) : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
            </div>
            {reserva.customerComments && (
              <p className="rounded-xl border border-slate-200 px-3.5 py-3 text-sm text-slate-600 sm:col-span-2">
                <span className="mb-1 block text-xs font-medium text-slate-500">Comentarios</span>
                {reserva.customerComments}
              </p>
            )}
            {travelers.length > 0 && (
              <div className="mt-4">
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Acompañantes · {travelers.length}</p>
                <ul className="grid gap-2 sm:grid-cols-2">
                  {travelers.map((t, i) => (
                    <li key={i} className="rounded-xl border border-slate-200 px-3.5 py-3 text-sm">
                      <p className="font-semibold text-slate-900">
                        {`${String(t.firstName ?? '').trim()} ${String(t.lastName ?? '').trim()}`.trim() || `Pasajero ${i + 2}`}
                      </p>
                      <p className="mt-1 text-xs leading-5 text-slate-500">
                        {[
                          t.birthDate ? `Nac. ${adminDateLabel(t.birthDate)}` : null,
                          t.document ? `DNI ${String(t.document)}` : null,
                          t.phone ? String(t.phone) : null,
                          t.nationality ? String(t.nationality) : null,
                        ]
                          .filter(Boolean)
                          .join(' · ') || 'Sin datos adicionales'}
                      </p>
                      {Boolean(t.diet) && <p className="mt-1 text-xs text-slate-600">Dieta: {String(t.diet)}</p>}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </Panel>
      <Purchases items={otherPurchases} />
    </>
  );
}
