import type { Firestore } from 'firebase-admin/firestore';
import { after } from 'next/server';
import { runCommercialSync } from './commercial-sync-server';

export function processCommercialChanges(db: Firestore) {
  after(async () => {
    try {
      await runCommercialSync(db);
    } catch (error) {
      console.error('[sincronización comercial] El cron retomará el último lote pendiente', error);
    }
  });
}
