import { isCorporateEmail, whatsappOnlyError } from '@/lib/reservas/customer-contact';

type Props = {
  customerEmail: string;
  customerPhone: string;
  customerCountry: string;
  whatsappOnly: boolean;
  manual: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
};

export default function CustomerEmailPreference(props: Props) {
  const error = whatsappOnlyError(props);
  if (isCorporateEmail(props.customerEmail)) {
    return <p className="text-xs font-medium text-amber-800">Es una casilla de BAFT. Verificá el email del titular antes de enviar.</p>;
  }
  if (!props.manual || props.customerEmail.trim()) return null;
  return <div className="space-y-1 text-sm">
    <label className="flex cursor-pointer items-center gap-2">
      <input type="checkbox" checked={props.whatsappOnly} disabled={props.disabled}
        onChange={e => props.onChange(e.target.checked)} />
      Cliente sin email · Solo WhatsApp
    </label>
    {props.whatsappOnly && <p className={error ? 'text-xs text-amber-800' : 'text-xs text-slate-600'}>
      {error || 'La confirmación y el voucher se comparten manualmente por WhatsApp.'}
    </p>}
  </div>;
}
