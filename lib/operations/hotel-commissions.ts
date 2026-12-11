import type { HotelCommissions, PackageOperations } from './types';

export function isHotelSellerAllowed(sellerHotelIds: readonly string[] | null | undefined, hotelId: string): boolean {
  return sellerHotelIds == null || sellerHotelIds.includes(hotelId);
}

export function resolveHotelCommissions(
  hotel?: HotelCommissions, override?: PackageOperations['hotels'][number],
): HotelCommissions {
  const cash = override?.cash ?? hotel?.cash;
  const deposit = override?.deposit ?? override?.bank ?? hotel?.deposit ?? hotel?.bank;
  const creditCard = override?.creditCard ?? override?.bank ?? hotel?.creditCard ?? hotel?.bank ?? hotel?.deposit;

  return {
    ...(cash ? { cash } : {}),
    ...(deposit ? { deposit } : {}),
    ...(creditCard ? { creditCard } : {}),
  };
}
