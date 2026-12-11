export const auditModules = {
  reservations: 'Reservas', excursions: 'Excursiones', extras: 'Adicionales', payments: 'Pagos',
  hotels: 'Hoteles', providers: 'Proveedores', vendors: 'Vendedores', customers: 'Clientes',
  commissions: 'Comisiones', emails: 'Correos', content: 'Contenido',
  users: 'Usuarios', settings: 'Configuración',
} as const;

export const auditActions = {
  create: 'Creación', update: 'Modificación', cancel: 'Cancelación', delete: 'Eliminación', restore: 'Restauración',
  payment: 'Movimiento', reversal: 'Anulación', permissions: 'Acceso y permisos', send: 'Envío', session: 'Sesión',
} as const;

export type AuditModule = keyof typeof auditModules;
export type AuditAction = keyof typeof auditActions;

export type AuditActor = {
  uid: string | null; email: string | null; role: 'superAdmin' | 'admin' | 'vendor' | 'system' | 'unknown';
  ip: string | null; browser: string | null;
};

export type AuditChange = { field: string; before: unknown; after: unknown };
export type AuditEventInput = {
  module: AuditModule; action: AuditAction; recordId: string; label?: string;
  before?: object | null; after?: object | null;
};
export type AuditEvent = Omit<AuditEventInput, 'before' | 'after'> & {
  id: string; recordedAt: string | null; actor: AuditActor; changes: AuditChange[];
};
export type AuditedArchive = {
  id: string; code: string; customer: string; excursion: string; deletedAt: string | null;
  deletedBy: string | null; restoredAt: string | null; restorable: boolean; snapshotId: string | null;
};
