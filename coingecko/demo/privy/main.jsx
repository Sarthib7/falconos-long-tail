import React from 'react';
import { createRoot } from 'react-dom/client';
import DevnetWalletPanel from './DevnetWalletPanel.jsx';

const mount = document.getElementById('privy-root');
if (mount) {
  const appId = mount.dataset.privyAppId || '';
  const rpcUrl = mount.dataset.rpcUrl || 'https://api.devnet.solana.com';
  createRoot(mount).render(<DevnetWalletPanel appId={appId} rpcUrl={rpcUrl} />);
}
