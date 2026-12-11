export type AccountAccess = {
  uid: string;
  admin: boolean;
  superAdmin: boolean;
  needsSuperAdminVerification: boolean;
  vendor: boolean;
  passwordChangeVendorId: string | null;
};

export type EditableAccount = {
  uid: string;
  email: string;
  name: string;
  disabled: boolean;
  admin: boolean;
  superAdmin: boolean;
  protectedAdmin: boolean;
  vendor: boolean;
  vendorId: string | null;
};
