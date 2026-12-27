import { setupIonicReact } from '@ionic/react';
import '@ionic/react/css/core.css';
import '@ionic/react/css/normalize.css';
import '@ionic/react/css/structure.css';
import '@ionic/react/css/typography.css';
import '@ionic/react/css/padding.css';
import { FourDProvider } from '@miyako/four-d-react';
import { createRoot } from 'react-dom/client';
import { App, BackendContext } from './App';
import { createBackend } from './backend';

setupIonicReact();
void createBackend().then((backend) => {
  createRoot(document.getElementById('root')!).render(
    <FourDProvider client={backend.client}><BackendContext.Provider value={backend}><App /></BackendContext.Provider></FourDProvider>,
  );
});
