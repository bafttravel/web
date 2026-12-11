export type AccountAccess = {
  uid: string;
  admin: boolean;
  vendor: boolean;
  passwordChangeVendorId: string | null;
};

export type EditableAccount = {
  uid: string;
  email: string;
  name: string;
  disabled: boolean;
  admin: boolean;
  vendor: boolean;
  vendorId: string | null;
};
