import { NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { guardAdmin } from '@/lib/vendor-admin';
import { readCommercialCatalogs, readOperationsData } from '@/lib/operations/server';
import { liveCommercialRates, settlementRateFields } from '@/lib/operations/commercial-rates';
import { currencySchema } from '@/lib/operations/schemas';
import { financeEntrySchema } from '@/lib/operations/payment-schemas';
import { buildBaftravelLiquidation, buildFinancialDashboard, effectiveLedger, filterHotelBalanceObligations, hotelBalanceTotals, hotelMovementLimit, matchesLiquidationFilters, providerPaymentLimit, sortFinanceRecordsByCreation } from '@/lib/operations/finance';
import { ageAt, dateKey, reservationFinancials, type BusinessReservation } from '@/lib/operations/calculations';
import type { LedgerEntry, PaymentRecord } from '@/lib/operations/types';
import { baftravelLiquidationWorkbook, financeTemplateWorkbook, hotelAccountsWorkbook, providerPaymentsWorkbook, type FinanceExcelRow, type FinanceExcelTemplate } from '@/lib/operations/excel';
import { currencyCode, currencyWarning } from '@/lib/operations/currency';
import { isLegacyHotelPaymentView, matchesDepartureRange, paymentKindForView, paymentObligationVisible, paymentReservationLabel, parsePaymentView } from '@/lib/admin/payments';
import { createPaymentSearch, PAYMENT_SEARCH_MAX_LENGTH } from '@/lib/admin/payment-search';
import { adminDateLabel, adminDateTimeLabel, dateOnly } from '@/lib/admin/dates';
import { buildHotelAccounts, hotelAccountFilters, hotelAccountMatchesFilter, hotelReservationsWithoutCurrency, parseHotelAccountFilter } from '@/lib/operations/hotel-accounts';
import { buildProviderPaymentRows, providerPaymentRowVisible } from '@/lib/operations/provider-payments';
import { appendAuditEvent, auditActor } from '@/lib/admin/audit-server';

export const runtime = 'nodejs';
export const maxDuration = 60;
export async function GET(request: Request) {
  const guard = await guardAdmin(request); if (guard instanceof NextResponse) return guard;
  const url = new URL(request.url); const currency = currencySchema.safeParse(url.searchParams.get('currency') ?? 'ARS');
  if (!currency.success) return NextResponse.json({ error: 'Moneda inválida' }, { status: 400 });
  try {
    const data = await readOperationsData(guard.db); const dashboard = buildFinancialDashboard(data, currency.data);
    const baftravelLiquidation = buildBaftravelLiquidation(data, currency.data);
    const ledgerByCreation = sortFinanceRecordsByCreation(data.ledger.filter((entry) => currencyCode(entry.currency) === currency.data));
    const reservations = data.reservations.filter((r) => currencyCode(r.currency) === currency.data).map((r) => ({
      id: r.id, name: paymentReservationLabel(r), hotelId: r.operations?.sellerHotelId ?? '', netSale: dashboard.netSales.get(r.id),
      reservationCode: r.reservationCode, date: r.date, packageTitle: r.packageTitle, experienceTitle: r.experienceTitle, customerName: r.customerName, currency: r.currency,
    }));
    if (url.searchParams.get('format') === 'xlsx') {
      const section = url.searchParams.get('seccion');
      const view = isLegacyHotelPaymentView(section) ? section : parsePaymentView(section);
      const party = url.searchParams.get('party') || '';
      const from = url.searchParams.get('desde') || '';
      const to = url.searchParams.get('hasta') || '';
      if ((from && !dateOnly(from)) || (to && !dateOnly(to)) || (from && to && from > to)) {
        return NextResponse.json({ error: 'Rango de fechas de excursión inválido' }, { status: 400 });
      }
      const period = from || to
        ? `Desde ${from ? adminDateLabel(from) : 'Sin límite'} al ${to ? adminDateLabel(to) : 'Sin límite'}`
        : 'Todos los períodos';
      const excursion = url.searchParams.get('excursion') || '';
      const state = url.searchParams.get('estado') || 'all';
      const mode = url.searchParams.get('mode') === 'history' ? 'history' : 'pending';
      const query = url.searchParams.get('q') || '';
      const search = createPaymentSearch(query, currency.data);
      if (view === 'cuentas-hoteles') {
        const filter = parseHotelAccountFilter(url.searchParams.get('estado'));
        const byReservation = url.searchParams.get('agrupar') === 'reserva';
        const visible = buildHotelAccounts(data.counterparties, dashboard.obligations, hotelReservationsWithoutCurrency(data.reservations), { hotelId: party, excursion, from, to, byReservation })
          .filter((account) => hotelAccountMatchesFilter(account, filter) && (!search || search.hotelAccount(account)));
        const hotelIds = new Set(visible.map(account => account.id));
        const accounts = byReservation ? buildHotelAccounts(data.counterparties.filter(item => hotelIds.has(item.id)),
          visible.flatMap(account => account.reservations), visible.flatMap(account => account.missingCurrency)) : visible;
        const buffer = await hotelAccountsWorkbook(accounts, {
          currency: currency.data, state: hotelAccountFilters[filter], query: query.slice(0, PAYMENT_SEARCH_MAX_LENGTH),
          warning: currencyWarning(dashboard.currencyIssues), excursion, period,
          hotel: party ? data.counterparties.find((item) => item.id === party)?.name || accounts[0]?.name || 'Hotel seleccionado' : '',
        });
        return financeDownload(buffer, `BAFT-Cuentas-de-hoteles-${currency.data}-${Date.now()}.xlsx`);
      }
      if (view === 'proveedores' && !url.searchParams.has('mode')) {
        const payments = buildProviderPaymentRows(dashboard.obligations, ledgerByCreation, reservations, data.counterparties, currency.data)
          .filter((row) => providerPaymentRowVisible(row, { providerId: party, excursion, state, from, to }) && (!search || search.provider(row)));
        const buffer = await providerPaymentsWorkbook(payments, {
          grouped: url.searchParams.get('agrupar') === 'proveedor',
          currency: currency.data, period,
          provider: party ? data.counterparties.find((item) => item.id === party)?.name || payments[0]?.name || 'Proveedor seleccionado' : 'Todos',
          excursion: excursion || 'Todas', state: state === 'pending' ? 'Con saldo o por revisar' : state === 'settled' ? 'Saldados e históricos' : 'Todos',
          query: query.slice(0, PAYMENT_SEARCH_MAX_LENGTH), warning: currencyWarning(dashboard.currencyIssues),
        });
        return financeDownload(buffer, `BAFT-Pagos-a-proveedores-${currency.data}-${Date.now()}.xlsx`);
      }
      const displayDate = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date)
        ? `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)}`
        : date || 'Sin fecha';
      if (view === 'liquidaciones') {
        const vendor = url.searchParams.get('vendor') || '';
        const reservations = baftravelLiquidation.reservations.filter((row) =>
          matchesLiquidationFilters(row, { hotel: party, vendor, excursion, from, to, state }) && (!search || search.liquidation(row)));
        const buffer = await baftravelLiquidationWorkbook(reservations, { period, currency: currency.data });
        return financeDownload(buffer, `BAFT-Liquidaciones-BAFT-${currency.data}-${Date.now()}.xlsx`);
      }
      const displayDateTime = (date: unknown) => {
        const key = dateKey(date);
        return key ? adminDateTimeLabel(date) : 'Sin fecha';
      };
      const major = (amount: number | null | undefined): number | string => amount === null || amount === undefined ? 'Por revisar' : amount / 100;
      const reservationById = new Map(data.reservations.map((reservation) => [reservation.id, reservation]));
      const financeByReservation = new Map(data.reservations.map((reservation) => [reservation.id, reservationFinancials(reservation, data.payments, data.ledger)]));
      const activeLedger = effectiveLedger(data.ledger).filter((entry) => currencyCode(entry.currency) === currency.data);
      const reversals = new Map(data.ledger.filter((entry) => entry.reversalOf).map((entry) => [entry.reversalOf, entry]));
      const partyNames = new Map(data.counterparties.map(({ id, name }) => [id, name]));
      const historyKind = mode === 'history' ? paymentKindForView(view) : null;
      const matchingHistory = historyKind ? ledgerByCreation.filter((entry) => {
        if (entry.kind !== historyKind || (party && entry.counterpartyId !== party)) return false;
        const reservation = reservationById.get(entry.reservationId);
        if (!matchesDepartureRange(reservation?.date ?? '', from, to)) return false;
        if (!search) return true;
        const reservationName = reservation && currencyCode(reservation.currency) === currency.data ? paymentReservationLabel(reservation) : undefined;
        return search.history({ ...entry, kind: historyKind }, partyNames.get(entry.counterpartyId), reservationName, reversals.get(entry.id));
      }) : [];
      const matchingObligations = dashboard.obligations.filter((row) =>
        (!party || row.counterpartyId === party) && (!excursion || row.excursion === excursion) && matchesDepartureRange(row.date, from, to),
      );
      const passenger = (reservation: BusinessReservation) => `${reservation.customerName?.trim() || 'Sin informar'} x ${reservation.people}`;
      const passengerCounts = (reservation: BusinessReservation) => {
        const people = [
          reservation.customerBirthDate,
          ...(reservation.passengerDetails ?? []).map((person) => person.birthDate),
        ].slice(0, reservation.people);
        const minors = people.filter((birthDate) => {
          const age = ageAt(birthDate, reservation.date);
          return age !== null && age < 18;
        }).length;
        return { adults: Math.max(0, reservation.people - minors), minors };
      };
      const lastPaymentDate = (kinds: string[], reservationId: string, counterpartyId: string) => {
        const offsetSide = kinds.includes('hotel_payment') ? 'payable' : kinds.includes('hotel_receipt') ? 'receivable' : null;
        const entries = activeLedger.filter((entry) => kinds.includes(entry.kind) && entry.reservationId === reservationId && entry.counterpartyId === counterpartyId &&
          (entry.kind !== 'offset' || !offsetSide || !entry.offsetSide || entry.offsetSide === offsetSide))
          .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
        return entries[0] ? displayDateTime(entries[0].occurredAt) : '';
      };
      let template: FinanceExcelTemplate = view;
      let rows: FinanceExcelRow[] = [];
      let balanceTotals: { payable: number; receivable: number; balance: number } | undefined;

      if (view === 'proveedores') {
        template = 'proveedores';
        if (mode === 'history') {
          rows = matchingHistory.flatMap((entry) => {
            const reservation = reservationById.get(entry.reservationId);
            if (!reservation) return [];
            return [[
              partyNames.get(entry.counterpartyId) || 'Proveedor sin nombre',
              displayDate(reservation.date), reservation.packageTitle ?? reservation.experienceTitle ?? 'Sin excursión', passenger(reservation),
              entry.amount / 100, reversals.has(entry.id) ? 'Anulado' : 'Sí', displayDateTime(entry.occurredAt),
            ]];
          });
        } else {
          const obligations = matchingObligations.filter((row) => row.type === 'provider' && paymentObligationVisible(view, state, row) && (!search || search.obligation(view, row)));
          rows = obligations.flatMap((row) => {
            const reservation = reservationById.get(row.reservationId);
            if (!reservation) return [];
            const finances = financeByReservation.get(row.reservationId);
            const provider = finances?.providers.find((item) => item.providerId === row.counterpartyId);
            return [[
              row.name || 'Proveedor sin nombre', displayDate(row.date), row.excursion || 'Sin excursión', passenger(reservation),
              major(provider?.amount), row.provisional ? 'Por revisar' : row.payable === 0 ? 'Sí' : 'No',
              lastPaymentDate(['provider_payment'], row.reservationId, row.counterpartyId),
            ]];
          });
        }
      } else if (view === 'hoteles' || view === 'cobros-hoteles') {
        template = view;
        if (mode === 'history') {
          rows = matchingHistory.flatMap((entry) => {
            const reservation = reservationById.get(entry.reservationId);
            if (!reservation) return [];
            const finances = financeByReservation.get(entry.reservationId);
            const counts = passengerCounts(reservation);
            if (view === 'hoteles') return [[
              reservation.operations?.sellerHotelName || 'Hotel sin nombre', passenger(reservation), counts.adults, counts.minors,
              reservation.packageTitle ?? reservation.experienceTitle ?? 'Sin excursión', major(finances?.gross), major(finances?.hotelDepositCommission),
              major(finances?.hotelCardCommission), reversals.has(entry.id) ? 'Anulado' : 'Sí', displayDateTime(entry.occurredAt),
            ]];
            const cashCommission = finances?.hotelCashCommission;
            const expectedCash = cashCommission === null || cashCommission === undefined ? null : Math.max(0, (finances?.collectedByHotel ?? 0) - cashCommission);
            return [[
              reservation.operations?.sellerHotelName || 'Hotel sin nombre', passenger(reservation), counts.adults, counts.minors,
              reservation.packageTitle ?? reservation.experienceTitle ?? 'Sin excursión', major(finances?.gross), major(finances?.collectedByHotel),
              major(cashCommission), major(expectedCash), reversals.has(entry.id) ? 'Anulado' : 'Sí', displayDateTime(entry.occurredAt),
            ]];
          });
        } else {
          const obligations = matchingObligations.filter((row) => row.type === 'hotel' && paymentObligationVisible(view, state, row) && (!search || search.obligation(view, row)));
          rows = obligations.flatMap((row) => {
            const reservation = reservationById.get(row.reservationId);
            if (!reservation) return [];
            const finances = financeByReservation.get(row.reservationId);
            const counts = passengerCounts(reservation);
            const paid = view === 'hoteles'
              ? row.provisional ? 'Por revisar' : row.payable === 0 ? 'Sí' : 'No'
              : row.receiptStatus === 'review' ? 'Por revisar' : row.receiptStatus === 'settled' ? 'Sí' : 'No';
            const paymentDate = lastPaymentDate(view === 'hoteles' ? ['hotel_payment', 'offset'] : ['hotel_receipt', 'offset'], row.reservationId, row.counterpartyId);
            if (view === 'hoteles') return [[
              row.name || 'Hotel sin nombre', passenger(reservation), counts.adults, counts.minors, row.excursion || 'Sin excursión',
              major(finances?.gross), major(finances?.hotelDepositCommission), major(finances?.hotelCardCommission), paid, paymentDate,
            ]];
            const cashCommission = finances?.hotelCashCommission;
            const expectedCash = cashCommission === null || cashCommission === undefined ? null : Math.max(0, (finances?.collectedByHotel ?? 0) - cashCommission);
            return [[
              row.name || 'Hotel sin nombre', passenger(reservation), counts.adults, counts.minors, row.excursion || 'Sin excursión',
              major(finances?.gross), major(finances?.collectedByHotel), major(cashCommission), major(expectedCash), paid, paymentDate,
            ]];
          });
        }
      } else if (view === 'balance') {
        template = 'balance';
        const balanceRows = filterHotelBalanceObligations(dashboard.obligations, {
          hotelId: party || undefined, excursion: excursion || undefined, from: from || undefined, to: to || undefined,
          state: (['pending', 'settled', 'all'].includes(state) ? state : 'all') as 'pending' | 'settled' | 'all',
        }).filter((row) => !search || search.obligation('balance', row));
        balanceTotals = hotelBalanceTotals(balanceRows);
        rows = balanceRows.flatMap((row) => {
          const reservation = reservationById.get(row.reservationId);
          if (!reservation) return [];
          const counts = passengerCounts(reservation);
          const review = row.provisional || row.receiptStatus === 'review';
          return [[
            row.name || 'Hotel sin nombre', passenger(reservation), counts.adults, counts.minors, displayDate(row.date), row.excursion || 'Sin excursión',
            row.provisional ? 'Por revisar' : major(row.payable), row.receiptStatus === 'review' ? 'Por revisar' : major(row.receivable),
            review ? 'Por revisar' : major(row.payable - row.receivable),
          ]];
        });
      }

      const buffer = await financeTemplateWorkbook(template, rows, { period, currency: currency.data, balanceTotals });
      const fileNames: Record<FinanceExcelTemplate, string> = {
        proveedores: 'BAFT-Pagos-a-proveedores', hoteles: 'BAFT-Pagos-a-hoteles', 'cobros-hoteles': 'BAFT-Pagos-de-hoteles-a-BAFT',
        balance: 'BAFT-Balance-Hoteles', liquidaciones: 'BAFT-Liquidaciones-BAFT',
      };
      const fileName = `${fileNames[template]}-${currency.data}-${Date.now()}.xlsx`;
      return financeDownload(buffer, fileName);
    }
    const historyKinds = new Set<LedgerEntry['kind']>(['hotel_payment', 'hotel_receipt', 'provider_payment', 'offset']);
    const historyIds = new Set(ledgerByCreation.filter((e) => historyKinds.has(e.kind)).map((e) => e.id));
    const ledger = ledgerByCreation.filter((e) => historyKinds.has(e.kind) || e.kind === 'reversal' && historyIds.has(e.reversalOf));
    const baftravelLiquidationForUi = { reservations: baftravelLiquidation.reservations.map(({ email: _email, phone: _phone, ...reservation }) => reservation) };
    return NextResponse.json({ obligations: dashboard.obligations, balances: dashboard.balances, currencyIssues: dashboard.currencyIssues, totals: dashboard.totals, baftravelLiquidation: baftravelLiquidationForUi, currency: currency.data, reservations, counterparties: data.counterparties.map((p) => ({ id: p.id, name: p.name, kind: p.kind, ...(p.kind === 'hotel' && { paymentAlias: p.paymentAlias }) })), hotelCurrencyReview: hotelReservationsWithoutCurrency(data.reservations), ledger }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (e) { console.error('[finanzas]', e); return NextResponse.json({ error: 'No se pudieron calcular las finanzas; no se muestran totales parciales' }, { status: 500 }); }
}

function financeDownload(buffer: Awaited<ReturnType<typeof financeTemplateWorkbook>>, fileName: string) {
  return new Response(new Uint8Array(buffer), { headers: {
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': `attachment; filename="${fileName}"`,
    'Cache-Control': 'private, no-store',
  } });
}

export async function POST(request: Request) {
  const guard = await guardAdmin(request); if (guard instanceof NextResponse) return guard;
  const parsed = financeEntrySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Revisá el importe, fecha, concepto y comprobante' }, { status: 400 });
  const { requestId, expectedBalance, ...input } = parsed.data;
  try {
    if (Date.parse(input.occurredAt) > Date.now() + 60000) throw new Error('No se pueden registrar movimientos futuros');
    const user = await guard.auth.verifyIdToken((request.headers.get('authorization') ?? '').slice(7));
    const entryRef = guard.db.collection('operationsLedger').doc(requestId);
    await guard.db.runTransaction(async (tx) => {
      const existing = await tx.get(entryRef);
      if (existing.exists) {
        if (Object.entries(input).some(([key, value]) => (existing.data()?.[key] ?? '') !== value)) throw new Error('La solicitud ya se registró con otros datos. Actualizá el historial antes de repetirla');
        return;
      }
      const reservationRef = input.reservationId ? guard.db.collection('reservas').doc(input.reservationId) : null;
      const reservation = reservationRef ? await tx.get(reservationRef) : null;
      const entries = input.reservationId ? await tx.get(guard.db.collection('operationsLedger').where('reservationId', '==', input.reservationId)) : null;
      const payments = reservationRef ? await tx.get(reservationRef.collection('payments')) : null;
      const party = input.counterpartyId ? await tx.get(guard.db.collection('counterparties').doc(input.counterpartyId)) : null;
      const original = input.reversalOf ? await tx.get(guard.db.collection('operationsLedger').doc(input.reversalOf)) : null;
      const reversed = input.reversalOf ? await tx.get(guard.db.collection('operationsLedger').where('reversalOf', '==', input.reversalOf)) : null;
      const pairedRef = input.kind === 'offset' && input.pairedReservationId && input.pairedReservationId !== input.reservationId ? guard.db.collection('reservas').doc(input.pairedReservationId) : null;
      const paired = pairedRef ? await tx.get(pairedRef) : null;
      const pairedPayments = pairedRef ? await tx.get(pairedRef.collection('payments')) : null;
      const pairedEntries = pairedRef ? await tx.get(guard.db.collection('operationsLedger').where('reservationId', '==', input.pairedReservationId)) : null;
      if (input.reservationId && !reservation?.exists) throw new Error('La reserva no existe');
      if (input.counterpartyId && !party?.exists) throw new Error('No encontramos el hotel o proveedor seleccionado');
      if (input.kind === 'hotel_receipt' && input.method !== 'cash' && input.method !== 'transfer') throw new Error('La entrega del hotel a BAFT admite efectivo o transferencia');
      if (input.kind === 'reversal') {
        if (!original?.exists || original.data()?.kind === 'reversal' || reversed?.size) throw new Error('Movimiento inexistente o ya revertido');
        const o = original.data()!;
        if (o.kind === 'offset') throw new Error('Las compensaciones requieren revisión contable; no se revierten como dinero');
        if (!['hotel_payment', 'hotel_receipt', 'provider_payment'].includes(o.kind)) throw new Error('Solo se pueden anular pagos de las tareas disponibles');
        if (o.amount !== input.amount || o.currency !== input.currency || o.counterpartyId !== input.counterpartyId || o.reservationId !== input.reservationId || o.method !== input.method) throw new Error('La reversión debe coincidir con el movimiento original');
      } else if (input.reversalOf) throw new Error('Referencia de reversión inválida');
      let rateFields = {};
      let pairedRateFields = {};
      if (['hotel_payment', 'hotel_receipt', 'provider_payment', 'offset'].includes(input.kind)) {
        if (!reservation?.exists || !party?.exists) throw new Error('Seleccioná una reserva y un hotel o proveedor válidos');
        const stored = { ...reservation.data(), id: reservation.id } as BusinessReservation;
        const pairedStored = paired?.exists ? { ...paired.data(), id: paired.id } as BusinessReservation : undefined;
        const catalogFor = await readCommercialCatalogs(guard.db, tx, pairedStored ? [stored, pairedStored] : [stored]);
        if (currencyCode(stored.currency) !== input.currency) throw new Error('La moneda debe coincidir con la reserva');
        const ledger = entries!.docs.map((d) => ({ ...d.data(), id: d.id })) as LedgerEntry[];
        const r = liveCommercialRates(stored, ledger, catalogFor(stored));
        const f = reservationFinancials(r, payments!.docs.map((d) => ({ ...d.data(), id: d.id, reservationId: r.id })) as PaymentRecord[], ledger);
        rateFields = settlementRateFields(stored, r, input.kind, [input.counterpartyId]);
        let limit: number;
        if (input.kind === 'provider_payment') {
          if (party.data()?.kind !== 'provider') throw new Error('Seleccioná un proveedor');
          limit = providerPaymentLimit(r, f, effectiveLedger(ledger), input.counterpartyId, input.currency);
        } else if (input.kind === 'hotel_payment' || input.kind === 'hotel_receipt') {
          if (party.data()?.kind !== 'hotel') throw new Error('Seleccioná un hotel');
          limit = hotelMovementLimit(r, f, input.kind, input.counterpartyId, input.currency);
        } else {
          if (r.operations?.sellerHotelId !== input.counterpartyId) throw new Error('El hotel no corresponde a esta reserva');
          if (f.hotelPaymentProvisional || f.hotelReceiptReview) throw new Error('Faltan datos para calcular la liquidación del hotel');
          let receivable = f.hotelReceivable;
          if (pairedRef) {
            if (!pairedStored) throw new Error('La reserva a compensar no existe');
            const pairedLedger = pairedEntries!.docs.map((d) => ({ ...d.data(), id: d.id })) as LedgerEntry[];
            const p = liveCommercialRates(pairedStored, pairedLedger, catalogFor(pairedStored));
            if (p.operations?.sellerHotelId !== input.counterpartyId || currencyCode(p.currency) !== input.currency) throw new Error('Solo se pueden compensar deudas del mismo hotel y moneda');
            const pairedFinance = reservationFinancials(p, pairedPayments!.docs.map((d) => ({ ...d.data(), id: d.id, reservationId: p.id })) as PaymentRecord[], pairedLedger);
            if (pairedFinance.hotelPaymentProvisional || pairedFinance.hotelReceiptReview) throw new Error('La otra reserva tiene datos financieros incompletos');
            receivable = pairedFinance.hotelReceivable;
            pairedRateFields = settlementRateFields(pairedStored, p, input.kind, [input.counterpartyId]);
          }
          limit = Math.min(f.hotelPayable, receivable);
        }
        if (expectedBalance !== undefined && limit !== expectedBalance) throw new Error('El saldo cambió. Actualizá la lista y volvé a abrir el movimiento.');
        if (input.amount > limit) throw new Error('El importe supera el saldo pendiente');
      }
      if (input.kind === 'offset' && input.method !== 'credit_balance') throw new Error('Las compensaciones usan saldo a favor');
      if (input.kind !== 'offset' && input.method === 'credit_balance') throw new Error('Un saldo a favor no es un movimiento de dinero');
      tx.create(entryRef, { ...input, ...(pairedRef ? { offsetSide: 'payable' } : {}), recordedBy: user.email ?? user.uid, createdAt: FieldValue.serverTimestamp() });
      if (pairedRef) {
        tx.create(guard.db.collection('operationsLedger').doc(`${requestId}_receive`), { ...input, reservationId: input.pairedReservationId, pairedReservationId: input.reservationId, offsetSide: 'receivable', recordedBy: user.email ?? user.uid, createdAt: FieldValue.serverTimestamp() });
        tx.update(pairedRef, { ...pairedRateFields, financeVersion: FieldValue.increment(1) });
      }
      if (reservationRef) tx.update(reservationRef, { ...rateFields, financeVersion: FieldValue.increment(1) });
      appendAuditEvent(guard.db, tx, auditActor(request, guard.user), {
        module: 'payments', action: input.kind === 'reversal' ? 'reversal' : 'payment',
        recordId: requestId, label: reservation?.data()?.reservationCode || input.reservationId || requestId, after: input,
      });
    });
    return NextResponse.json({ id: requestId });
  } catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : 'No se pudo registrar el movimiento' }, { status: 400 }); }
}
