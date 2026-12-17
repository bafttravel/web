import { currencyCode } from './currency.ts';
import { currencySchema, providerTermsSchema } from './schemas.ts';
import type { CommissionRule, MoneyCurrency, PackageOperations } from './types';

export type ProviderTerms = PackageOperations['providers'][number];
export type ProviderRate = Pick<ProviderTerms, 'rule' | 'currencies'>;

// Legacy percentages were universal, while fixed commissions always carried their own currency.
export function rateCurrencies({ rule, currencies }: ProviderRate): readonly MoneyCurrency[] {
  return rule.type === 'percent' ? currencies ?? currencySchema.options : [rule.currency];
}

export function providerRuleForCurrency(terms: ProviderTerms | undefined, currency: unknown): CommissionRule | null {
  const parsed = providerTermsSchema.safeParse(terms);
  if (!parsed.success) return null;
  const base = parsed.data;
  // Older catalog clients omitted the currency; only an unscoped legacy rule is unambiguous.
  if (currency === undefined && !base.currencies && !base.overrides?.length) return base.rule;
  const code = currencySchema.safeParse(currencyCode(currency));
  if (!code.success) return null;
  const match = base.overrides?.find(rate => rateCurrencies(rate).includes(code.data)) ?? base;
  return rateCurrencies(match).includes(code.data) ? match.rule : null;
}
