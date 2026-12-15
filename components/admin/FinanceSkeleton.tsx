import type { PaymentView } from '@/lib/admin/payments';

function FilterShape({ className = '' }: { className?: string }) {
  return <div className={`grid min-w-0 gap-3 py-0.5 ${className}`}>
    <span className="h-3 w-2/5" />
    <span className="h-[42px]" />
  </div>;
}

export default function FinanceSkeleton({ view }: { view: PaymentView }) {
  const liquidation = view === 'liquidaciones';
  return <div role="status" className="admin-payment-skeleton">
    <span className="sr-only">Cargando pagos</span>
    <div aria-hidden="true" className="space-y-6">
      <div className={`admin-finance-metrics ${liquidation ? 'admin-baftravel-metrics' : 'admin-payment-balances'}`}>
        {liquidation ? Array.from({ length: 4 }, (_, index) => <div key={index}>
          <header><span className="size-7" /><span className="h-4 w-3/5" /></header>
          {[0, 1, 2].map(line => <div key={line} className="grid gap-3 p-2.5">
            <span className="h-3 w-2/5" /><span className="h-4 w-3/5 justify-self-end" />
          </div>)}
        </div>) : ['w-1/2', 'w-2/5', 'w-3/5'].map(width => <div key={width}>
          <header><span className={`h-4 ${width}`} /><span className="admin-payment-balance-icon" /></header>
          <span className="my-1 h-6 w-3/5" />
          <span className="mt-1 h-3 w-4/5" />
        </div>)}
      </div>
      <div className="grid gap-4 py-1">
        <span className="h-4 w-48 max-w-full" />
        <span className="h-3 w-3/4 max-w-md" />
      </div>
      <div className="admin-payment-filter-panel">
        <div className="admin-payment-filter-header">
          <div><span className="size-[34px]" /><span className="h-4 w-16" /></div>
          <span className="h-10 w-56 max-w-full" />
        </div>
        <div className="admin-payment-filter-body">
          <div className={`admin-payment-filters${liquidation ? '' : ' admin-payment-filters-accounts'}`}>
            <FilterShape />
            <FilterShape />
            {liquidation && <FilterShape />}
            <FilterShape className="admin-payment-filter-state" />
            {liquidation && <><FilterShape /><FilterShape /></>}
            <FilterShape className="admin-payment-filter-currency" />
          </div>
          <div className="admin-payment-search"><FilterShape /></div>
        </div>
      </div>
      {liquidation && <div className="liquidation-totals">
        {[0, 1, 2].map(index => <div key={index} className="grid gap-3">
          <span className="h-3 w-2/3" /><span className="h-5 w-1/2" />
        </div>)}
      </div>}
      <div className="admin-payment-skeleton-list">
        {['w-2/3', 'w-4/5', 'w-1/2', 'w-3/4', 'w-3/5', 'w-5/6'].map((width, index) => <div key={width}>
          <span className={`h-3 ${width}`} />
          <span className="h-3 w-2/3" />
          <span className={`h-3 ${index % 2 ? 'w-3/4' : 'w-1/2'}`} />
          <span className="h-4 w-3/5 justify-self-end" />
          {view === 'cuentas-hoteles' && <span className="h-5 w-16 max-w-full" />}
          <span className="h-6 w-10 justify-self-end" />
        </div>)}
      </div>
    </div>
  </div>;
}
