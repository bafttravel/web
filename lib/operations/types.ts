import type { PackageOperationsFormValue } from './schemas';
import { DEFAULT_SERVICE_COMPLETION_DELAY_HOURS } from '../reservas/service-completion.ts';

export type MoneyCurrency = 'ARS' | 'USD' | 'BRL' | 'EUR';
export const PROVIDER_RATE_BASIS = 'commission_on_net_sale' as const;
/** Amounts are integer minor units everywhere except editable rate values. */
export type CommissionRule = {
  type: 'percent' | 'per_person' | 'per_booking';
  value: number;
  currency: MoneyCurrency;
};
export type CommissionPaymentMethod = 'cash' | 'transfer' | 'card';
export type HotelCommissionPart = { method: CommissionPaymentMethod; share: number; rule: CommissionRule | null };
export type HotelCommissions = {
  cash?: CommissionRule;
  deposit?: CommissionRule;
  /** Explicit null means the directory contained an invalid card rule; never fall back to a deposit. */
  creditCard?: CommissionRule | null;
  /** Legacy combined bank rule; used only when a newer rule is missing. */
  bank?: CommissionRule;
};
export type Counterparty = {
  id: string;
  kind: 'hotel' | 'provider';
  name: string;
  image?: string;
  paymentAlias?: string;
  taxId: string;
  active: boolean;
  email: string;
  phone: string;
  contact: string;
  address: string;
  notes: string;
  commissions: HotelCommissions;
};
export type PackageOperations = {
  serviceStartTime?: string;
  serviceCompletionDelayHours?: number;
  /** Older excursions without a confirmed list admit any active seller; an empty list admits none. */
  sellerHotelIds?: string[];
  hotels: Array<{ hotelId: string; cash: CommissionRule | null; deposit?: CommissionRule | null; creditCard?: CommissionRule | null; bank?: CommissionRule | null }>;
  providers: PackageOperationsFormValue['providers'];
  addonProviders?: PackageOperationsFormValue['addonProviders'];
  addonLinks?: PackageOperationsFormValue['addonLinks'];
  archivedAddons?: import('./global-addons').ArchivedAddon[];
  availableAddonIds?: string[];
  globalAddon?: import('./global-addons').GlobalAddon;
  exclusiveAddonIds?: string[];
  costsComplete: boolean;
};
export type ReservationOperationsInput = {
  serviceExecuted: boolean;
  channel: import('../admin/sales-channels').SalesChannel;
  sellerHotelId: string;
  commissionMethod: CommissionPaymentMethod | '';
  pickupType: 'hotel' | 'other';
  pickupHotelId: string;
  pickupAddress: string;
  pickupTime: string;
  providerId?: string;
  notes: string;
  diet: string;
  automaticEmails: boolean;
};
export type ReservationOperations = Omit<ReservationOperationsInput, 'providerId'> & {
  /** Legacy storage only. Never collect, display or export this retired field. */
  room?: string;
  sellerHotelName: string;
  pickupHotelName: string;
  commissions: HotelCommissions | null;
  hotelCommissionParts?: HotelCommissionPart[];
  hotelCommissionPartsSource?: 'catalog' | 'manual';
  addonProviders?: Array<{
    index: number; addonId: string; providerId: string; name: string; percent: number; label: string;
    independent?: true; manual?: true;
    unavailable?: boolean;
  }>;
  providers: Array<{
    providerId: string; name: string; rule: CommissionRule | null; zeroCostConfirmed?: boolean; rateSource?: 'catalog' | 'manual';
    needsReconciliation?: boolean;
    /** Audit only. Both earlier BAFT formulas calculated commission on the excursion base. */
    rateBasis?: 'baft_commission' | 'baft_commission_net_sale' | typeof PROVIDER_RATE_BASIS;
  }>;
  costsComplete: boolean;
  version: 1;
};
export type ReservationProviderOption = { id: string; name: string; rule?: CommissionRule; zeroCommissionUnconfirmed?: boolean };
export type ReservationCatalog = { providers: ReservationProviderOption[]; sellerHotelIds: string[] | null;
  hotels?: PackageOperations['hotels'];
  addonProviders?: Array<{ addonId: string; providerId: string; name: string; percent: number; title?: string; aliases?: string[]; independent?: true; active?: boolean }> };
export type PaymentRecord = {
  id: string;
  reservationId: string;
  amount: number;
  currency: string;
  method: string;
  status: string;
  movementType?: string;
  collectedBy?: 'baft' | 'hotel';
  collectorConfirmed?: boolean;
  correctedBy?: string;
  correctsPaymentId?: string;
  includedInTotal?: boolean;
  occurredAt?: unknown;
  createdAt?: unknown;
};
export type LedgerEntry = {
  vendorTerms?: import('./calculations').VendorPayoutSnapshot;
  vendorName?: string;
  offsetSide?: 'payable' | 'receivable';
  pairedReservationId?: string;
  id: string;
  kind: 'hotel_payment' | 'hotel_receipt' | 'provider_payment' | 'vendor_payment' | 'expense' | 'income' | 'offset' | 'reversal';
  counterpartyId: string;
  reservationId: string;
  amount: number;
  currency: MoneyCurrency;
  method: string;
  note: string;
  occurredAt: string;
  createdAt?: unknown;
  recordedBy: string;
  receiptUrl: string;
  reversalOf: string;
  correctsMovementId?: string;
  reference?: string;
};
export const EMPTY_RULE: CommissionRule = { type: 'percent', value: 0, currency: 'ARS' };
export const EMPTY_PACKAGE_OPERATIONS: PackageOperationsFormValue = {
  hotels: [], providers: [], costsComplete: false,
  serviceStartTime: '', serviceCompletionDelayHours: DEFAULT_SERVICE_COMPLETION_DELAY_HOURS,
};
export const EMPTY_RESERVATION_OPERATIONS: ReservationOperationsInput = {
  serviceExecuted: false,
  channel: 'front',
  sellerHotelId: '', commissionMethod: '', pickupType: 'other', pickupHotelId: '', pickupAddress: '', pickupTime: '',
  notes: '', diet: '', automaticEmails: true,
};
