import {
  IonApp, IonBadge, IonButton, IonButtons, IonContent, IonHeader, IonInput, IonItem, IonLabel, IonList, IonModal, IonNote, IonPage, IonRefresher, IonRefresherContent, IonText, IonTitle, IonToolbar,
} from '@ionic/react';
import { formatDate, LoginModel, SyncModel, type LocalEntity } from '@miyako/four-d-ionic';
import { useFourDState, useLiveQuery } from '@miyako/four-d-react';
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react';
import type { Backend, Employee } from './backend';

export const BackendContext = createContext<Backend>(null!);
const useBackend = () => useContext(BackendContext);

export function App() {
  const { status } = useFourDState();
  const open = ['ready', 'syncing', 'offlineReady'].includes(status);
  return <IonApp>{open ? <EmployeesPage /> : <LoginPage />}</IonApp>;
}

function LoginPage() {
  const { client } = useBackend();
  const [model] = useState(() => new LoginModel(client));
  const { busy, error } = useSyncExternalStore(model.subscribe, model.getSnapshot);
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const submit = async () => { await model.submit({ name, password }); };
  return (
    <IonPage>
      <IonHeader><IonToolbar><IonTitle>Log in</IonTitle></IonToolbar></IonHeader>
      <IonContent className="ion-padding">
        <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <IonInput label="User" labelPlacement="stacked" name="user" autocapitalize="off" autocomplete="username" value={name} onIonInput={(e) => { setName(e.detail.value ?? ''); }} />
          <IonInput label="Password" labelPlacement="stacked" name="password" type="password" autocomplete="current-password" value={password} onIonInput={(e) => { setPassword(e.detail.value ?? ''); }} />
          {error && <IonText color="danger"><p>{error}</p></IonText>}
          <IonButton type="submit" expand="block" disabled={busy}>Log in</IonButton>
        </form>
      </IonContent>
    </IonPage>
  );
}

function EmployeesPage() {
  const { client, offline, employees } = useBackend();
  const { data, error } = useLiveQuery(employees, { orderBy: 'lastName' });
  const [sync, setSync] = useState<SyncModel>();
  const [editing, setEditing] = useState<LocalEntity<Employee> | 'new'>();
  useEffect(() => { const model = new SyncModel(client, offline); setSync(model); return () => { model.dispose(); }; }, [client, offline]);
  const logout = async () => {
    const waiting = (await offline.pending()).length;
    if (!waiting || window.confirm(`Discard ${waiting} unsent changes?`)) await client.auth.logout({ discardPending: true });
  };
  return (
    <IonPage>
      <IonHeader><IonToolbar>
        <IonTitle>Employees</IonTitle>
        <IonButtons slot="end">
          <IonButton onClick={() => { setEditing('new'); }}>New</IonButton>
          <IonButton onClick={() => { void logout(); }}>Log out</IonButton>
        </IonButtons>
      </IonToolbar></IonHeader>
      <IonContent>
        <IonRefresher slot="fixed" onIonRefresh={(e) => { void sync?.sync().finally(() => { void e.detail.complete(); }); }}><IonRefresherContent /></IonRefresher>
        {sync && <SyncBar model={sync} />}
        {error ? <IonText color="danger"><p>{String(error)}</p></IonText> : null}
        <IonList>
          {data?.entities.map((e) => (
            <IonItem key={e.key} button onClick={() => { setEditing(e); }}>
              <IonLabel><h2>{e.values.lastName}, {e.values.firstName}</h2><p>{e.values.employerName} {formatDate(e.values.birthDate)}</p></IonLabel>
              {(e.pending || e.conflict) && <IonBadge color={e.conflict ? 'danger' : 'warning'}>{e.conflict ? 'conflict' : 'unsent'}</IonBadge>}
            </IonItem>
          ))}
        </IonList>
        <IonModal isOpen={editing !== undefined} onDidDismiss={() => { setEditing(undefined); }}>
          {editing && <EditForm entity={editing === 'new' ? undefined : editing} close={() => { setEditing(undefined); }} />}
        </IonModal>
      </IonContent>
    </IonPage>
  );
}

function SyncBar({ model }: { model: SyncModel }) {
  const { status, operations, error } = useSyncExternalStore(model.subscribe, model.getSnapshot);
  return (
    <IonItem lines="full">
      <IonLabel><p>{status}, {operations.length} unsent</p>{error && <p>{error}</p>}</IonLabel>
      {model.conflicts.map((c) => <IonButton key={c.id} size="small" onClick={() => { void model.resolve(c.id, 'local').then(() => model.sync()); }}>Keep mine</IonButton>)}
      <IonButton size="small" slot="end" onClick={() => { void model.sync(); }}>Sync</IonButton>
    </IonItem>
  );
}

function EditForm({ entity, close }: { entity?: LocalEntity<Employee>; close: () => void }) {
  const { employees } = useBackend();
  const [firstName, setFirst] = useState(entity?.values.firstName ?? '');
  const [lastName, setLast] = useState(entity?.values.lastName ?? '');
  const [error, setError] = useState('');
  const run = (work: () => Promise<unknown>) => { work().then(close, (e: unknown) => { setError(String(e)); }); };
  return (
    <>
      <IonHeader><IonToolbar><IonTitle>{entity ? 'Edit' : 'New employee'}</IonTitle><IonButtons slot="end"><IonButton onClick={close}>Cancel</IonButton></IonButtons></IonToolbar></IonHeader>
      <IonContent className="ion-padding">
        <form onSubmit={(e) => { e.preventDefault(); run(() => (entity ? employees.update(entity.key, { firstName, lastName }) : employees.create({ firstName, lastName, companyID: 1 }))); }}>
          <IonInput label="First name" labelPlacement="stacked" name="firstName" value={firstName} onIonInput={(e) => { setFirst(e.detail.value ?? ''); }} />
          <IonInput label="Last name" labelPlacement="stacked" name="lastName" value={lastName} onIonInput={(e) => { setLast(e.detail.value ?? ''); }} />
          {error && <IonNote color="danger">{error}</IonNote>}
          <IonButton type="submit" expand="block">Save</IonButton>
          {entity && <IonButton expand="block" fill="clear" color="danger" onClick={() => { run(() => employees.delete(entity.key)); }}>Delete</IonButton>}
        </form>
      </IonContent>
    </>
  );
}
