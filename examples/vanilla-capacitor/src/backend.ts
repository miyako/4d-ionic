import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';
import { createFourD, forceLogin } from '@miyako/four-d';
import { bindAppLifecycle } from '@miyako/four-d-capacitor';
import { createOfflineClient, type OfflineProfile } from '@miyako/four-d-offline';
import { FourDCapacitor } from '@miyako/four-d-capacitor/auto';

export interface Employee { ID: number; firstName: string | null; lastName: string | null; birthDate: string | null; salary: number | null; companyID: number | null; clientRef: string | null; employerName: string | null }

const scopes: OfflineProfile = {
  Employees: { mode: 'mirror', attributes: ['firstName', 'lastName', 'birthDate', 'salary', 'companyID', 'clientRef', 'employerName'], idempotencyAttribute: 'clientRef' },
};

/** In the browser the app and 4D share one origin; on a device the app talks to the server directly. */
const baseUrl = Capacitor.isNativePlatform() ? 'http://localhost:38080' : location.origin;

export async function createBackend() {
  const platform = await FourDCapacitor.create({ databaseName: 'field' });
  const client = createFourD({
    baseUrl, transport: platform.transport, cookieStore: platform.cookies, session: platform.session,
    auth: forceLogin({ logoutFunction: 'logout' }), security: { allowInsecureLocalhost: true },
  });
  const offline = createOfflineClient({ client, store: platform.sqlite, blobs: platform.blobs, connectivity: platform.connectivity, scopes });
  bindAppLifecycle(App, client, offline);
  // Restores the last session. Without a network, local data opens; without a session, the login page does.
  await client.connect().catch(() => undefined);
  return { client, offline, employees: offline.dataclass<Employee>('Employees') };
}
export type Backend = Awaited<ReturnType<typeof createBackend>>;
