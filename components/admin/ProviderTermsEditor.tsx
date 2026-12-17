'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { currencySchema } from '@/lib/operations/schemas';
import { providerRuleForCurrency, rateCurrencies, type ProviderRate, type ProviderTerms } from '@/lib/operations/provider-terms';
import { providerRuleLabel } from '@/lib/operations/reservation-provider';
import { providerSplit } from '@/lib/operations/calculations';
import { moneyLabel } from '@/lib/operations/currency';
import CommissionRuleEditor from './CommissionRuleEditor';

const codes = currencySchema.options;
const specific = (rate: ProviderRate) => rate.rule.type !== 'percent' || !!rate.currencies;

export function ProviderCoverage({ terms }: { terms: ProviderTerms }) {
  return <div className="grid gap-2 sm:grid-cols-2">
    {codes.map(code => {
      const rule = providerRuleForCurrency(terms, code);
      return <div key={code} className="flex flex-wrap justify-between gap-1 rounded-md border bg-white px-3 py-2 text-sm">
        <strong>{code}</strong><span className={rule ? '' : 'text-amber-800'}>{rule ? providerRuleLabel(rule) : 'Por revisar'}</span>
      </div>;
    })}
  </div>;
}

export default function ProviderTermsEditor({ terms, confirmed, onChange }: {
  terms: ProviderTerms; confirmed: boolean; onChange: (terms: ProviderTerms) => void;
}) {
  const [currency, setCurrency] = useState<typeof codes[number]>(codes[0]);
  const [sale, setSale] = useState('1000');
  const [people, setPeople] = useState('2');
  const rates: ProviderRate[] = [{ rule: terms.rule, ...(terms.currencies && { currencies: terms.currencies }) }, ...(terms.overrides ?? [])];
  const available = (index: number) => codes.filter(code => !rates.some((rate, i) =>
    i !== index && specific(rate) && rateCurrencies(rate).includes(code)));
  const next = available(-1)[0];
  const save = ([base, ...overrides]: ProviderRate[]) => onChange({ providerId: terms.providerId, ...base, ...(overrides.length > 0 && { overrides }) });
  const rule = providerRuleForCurrency(terms, currency);
  const split = providerSplit(rule, sale ? Math.round(Number(sale) * 100) : null, Number(people), currency);
  const missing = codes.filter(code => !providerRuleForCurrency(terms, code));
  return <div className="mt-3 grid min-w-0 gap-3">
    {rates.map((rate, index) => {
      const choices = available(index);
      const general = !specific(rate);
      const change = (value: ProviderRate) => save(rates.map((item, i) => index === i ? value : item));
      const label = index ? `Tarifa específica ${index}` : 'Comisión de BAFT';
      return <div key={index} className="grid min-w-0 gap-3 rounded-lg border bg-white p-3">
        <CommissionRuleEditor label={label} value={rate.rule} hidePercentageCurrency availableCurrencies={choices}
          onChange={rule => {
            if (rule.type === 'percent') {
              const currencies = rate.rule.type === 'percent' ? rate.currencies : [rate.rule.currency];
              change({ rule, ...(currencies && { currencies }) });
            } else if (choices.length) {
              change({ rule: { ...rule, currency: rate.currencies?.[0] ?? (choices.includes(rule.currency) ? rule.currency : choices[0]) } });
            }
          }} />
        {rate.rule.type === 'percent' && <div role="group" aria-label={`${label}: monedas`} className="payment-state-options">
          {!index && <button type="button" aria-pressed={general} onClick={() => change({ rule: rate.rule })}>Todas las monedas</button>}
          {codes.map(code => {
            const selected = !!rate.currencies?.includes(code);
            return <button key={code} type="button" aria-pressed={selected}
              disabled={!choices.includes(code) || (selected && rate.currencies?.length === 1)}
              onClick={() => change({ rule: rate.rule, currencies: selected
                ? rate.currencies!.filter(item => item !== code) : [...(rate.currencies ?? []), code] })}>{code}</button>;
          })}
        </div>}
        {index > 0 && <Button className="justify-self-end" type="button" variant="ghost"
          onClick={() => save(rates.filter((_, i) => i !== index))}>Quitar tarifa</Button>}
      </div>;
    })}
    {next && <Button type="button" variant="outline" className="justify-self-start"
      onClick={() => save([...rates, { rule: { type: 'percent', value: 0, currency: next }, currencies: [next] }])}>
      Agregar tarifa por moneda
    </Button>}
    <p className="admin-operation-description">La tarifa específica reemplaza al porcentaje general. Los importes fijos se cargan por moneda, sin conversión.</p>
    <ProviderCoverage terms={terms} />
    {!!terms.providerId && !!missing.length && <p className="text-sm text-amber-900">Sin tarifa para {missing.join(', ')}. El costo queda por revisar y el pago se bloquea.</p>}
    <details className="min-w-0 rounded-lg border bg-white p-3 text-sm">
      <summary className="cursor-pointer font-semibold">Simular comisión y costo</summary>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <label>Moneda<select value={currency} onChange={e => setCurrency(currencySchema.parse(e.target.value))}>{codes.map(code => <option key={code}>{code}</option>)}</select></label>
        <label>Venta neta con adicionales<Input type="number" step="any" value={sale} onChange={e => setSale(e.target.value)} /></label>
        <label>Pasajeros<Input type="number" step="any" value={people} onChange={e => setPeople(e.target.value)} /></label>
      </div>
      <div role="status" className="mt-3 flex flex-wrap gap-x-5 gap-y-1">
        {!rule ? 'Por revisar: falta una tarifa para esta moneda.' : !rule.value && !confirmed ? 'Confirmá la comisión cero.'
          : split.issue === 'excessive' ? 'La comisión supera la venta neta.'
          : split.issue || !Number.isSafeInteger(Number(people)) || Number(people) < 1 ? 'Revisá la venta y los pasajeros.'
          : <><span>Comisión BAFT: <strong>{moneyLabel(split.commission, currency)}</strong></span>
            <span>Costo proveedor: <strong>{moneyLabel(split.amount, currency)}</strong></span></>}
      </div>
    </details>
  </div>;
}
