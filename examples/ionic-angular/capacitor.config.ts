import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.example.fourd.angular',
  appName: '4D Angular',
  webDir: 'www/browser',
  // Capacitor's debug log prints whatever crosses the native bridge, including cookies and records.
  loggingBehavior: 'none',
  plugins: {
    // The SDK keeps the session cookie itself; the native jar must not add its own.
    CapacitorHttp: { enabled: false },
    CapacitorSQLite: { iosDatabaseLocation: 'Library/CapacitorDatabase', iosIsEncryption: false, androidIsEncryption: false },
  },
};
export default config;
