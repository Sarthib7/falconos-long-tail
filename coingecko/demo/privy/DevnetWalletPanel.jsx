/**
 * Devnet-only Privy embedded wallet panel for the Coingecko demo.
 * Reuses FalconOS Privy Solana hooks (same patterns as web/dashboard/EmbeddedWallet.jsx).
 * Signs with chain solana:devnet only — never mainnet.
 */
import React, { useMemo, useState } from 'react';
import { PrivyProvider, usePrivy } from '@privy-io/react-auth';
import {
  useCreateWallet,
  useSignTransaction,
  useWallets,
} from '@privy-io/react-auth/solana';

const PRIVY_WALLET_CLIENTS = new Set(['privy', 'privy-v2']);

function isFalconWallet(account) {
  return (
    account?.type === 'wallet' &&
    account.chainType === 'solana' &&
    account.imported === false &&
    PRIVY_WALLET_CLIENTS.has(account.walletClientType)
  );
}

function InnerPanel({ rpcUrl }) {
  const { ready, authenticated, user, login, logout } = usePrivy();
  const { wallets } = useWallets();
  const { createWallet } = useCreateWallet();
  const { signTransaction } = useSignTransaction();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState(null);
  const [balances, setBalances] = useState(null);
  const [review, setReview] = useState(null);
  const [amount, setAmount] = useState('0.1');

  const walletAccount = useMemo(() => {
    const linked = Array.isArray(user?.linkedAccounts) ? user.linkedAccounts : [];
    return linked.find(isFalconWallet) || null;
  }, [user]);
  const address = walletAccount?.address || null;
  const wallet = wallets.find((w) => w.address === address && w.standardWallet?.isPrivyWallet === true) || null;

  async function ensureWallet() {
    setError(null);
    setBusy('Creating embedded Solana wallet…');
    try {
      if (!walletAccount) {
        await createWallet({ createAdditional: false });
      }
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy('');
    }
  }

  async function refreshBalances() {
    if (!address) return;
    setBusy('Fetching Devnet balances…');
    setError(null);
    try {
      const res = await fetch(`/api/devnet/balances?address=${encodeURIComponent(address)}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message || 'Balance fetch failed');
      setBalances(json);
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy('');
    }
  }

  async function prepareTransfer() {
    if (!address) return;
    setBusy('Running risk gate + building Devnet transfer…');
    setError(null);
    setReview(null);
    try {
      const res = await fetch('/api/devnet/prepare', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          fromAddress: address,
          amountUsdc: Number(amount),
          coinId: 'jupiter-exchange-solana',
          offline: true,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message || json?.gate?.reason || 'Prepare failed');
      setReview(json);
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy('');
    }
  }

  async function approveAndSend() {
    if (!review?.serializedTransactionBase64 || !wallet) return;
    setBusy('Awaiting Privy Devnet signature…');
    setError(null);
    try {
      const bytes = Uint8Array.from(atob(review.serializedTransactionBase64), (c) => c.charCodeAt(0));
      const signed = await signTransaction({
        transaction: bytes,
        wallet,
        chain: 'solana:devnet',
        options: { uiOptions: { title: 'Review Devnet USDC transfer (Devnet only)' } },
      });
      const signedBytes = signed?.signedTransaction;
      if (!(signedBytes instanceof Uint8Array)) {
        throw new Error('Privy did not return a signed transaction');
      }
      const res = await fetch('/api/devnet/submit', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          signedTransactionBase64: btoa(String.fromCharCode(...signedBytes)),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message || 'Submit failed');
      setReview({ ...review, sent: json });
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy('');
    }
  }

  if (!ready) return <p className="status">Loading Privy…</p>;

  return (
    <div className="privy-panel" data-testid="privy-panel">
      <p>
        Devnet embedded wallet via Privy (Google / email). RPC: <code>{rpcUrl}</code>. Never mainnet.
      </p>
      {!authenticated ? (
        <button type="button" className="btn-primary" data-testid="privy-login" onClick={() => login()}>
          Sign in with Privy
        </button>
      ) : (
        <div className="fields">
          <p>
            Signed in{user?.email?.address ? ` as ${user.email.address}` : ''}.{' '}
            <button type="button" className="btn-secondary" onClick={() => logout()}>
              Sign out
            </button>
          </p>
          {!address ? (
            <button type="button" className="btn-primary" onClick={ensureWallet}>
              Create Devnet Solana wallet
            </button>
          ) : (
            <>
              <label>
                Embedded wallet address
                <input readOnly value={address} data-testid="privy-address" />
              </label>
              <div className="actions">
                <button type="button" className="btn-secondary" onClick={refreshBalances}>
                  Refresh Devnet balances
                </button>
              </div>
              {balances ? (
                <pre className="answer" data-testid="privy-balances">
                  {JSON.stringify(balances, null, 2)}
                </pre>
              ) : null}
              <label>
                USDC amount (max 5)
                <input
                  type="number"
                  min="0.000001"
                  max="5"
                  step="0.1"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
              </label>
              <div className="actions">
                <button type="button" className="btn-primary" onClick={prepareTransfer}>
                  Risk-gate + prepare Devnet transfer
                </button>
                {review?.serializedTransactionBase64 && !review?.sent ? (
                  <button type="button" className="btn-secondary" data-testid="privy-approve" onClick={approveAndSend}>
                    Approve in Privy + send (Devnet)
                  </button>
                ) : null}
              </div>
              {review ? (
                <pre className="answer" data-testid="privy-review">
                  {JSON.stringify(
                    {
                      gate: review.gate,
                      risk: review.risk,
                      prepared: review.prepared,
                      sent: review.sent || null,
                    },
                    null,
                    2,
                  )}
                </pre>
              ) : null}
            </>
          )}
        </div>
      )}
      {busy ? <p className="status">{busy}</p> : null}
      {error ? (
        <p className="status err" data-testid="privy-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export default function DevnetWalletPanel({ appId, rpcUrl }) {
  if (!appId) {
    return (
      <p className="status" data-testid="privy-disabled">
        Privy demo wallet is disabled. Set public <code>PRIVY_APP_ID</code> and rebuild the Privy panel
        (<code>npm run coingecko:demo:build-privy</code>). No Privy secret belongs in the browser.
      </p>
    );
  }
  return (
    <PrivyProvider
      appId={appId}
      config={{
        loginMethods: ['google', 'email'],
        embeddedWallets: {
          solana: { createOnLogin: 'users-without-wallets' },
        },
      }}
    >
      <InnerPanel rpcUrl={rpcUrl || 'https://api.devnet.solana.com'} />
    </PrivyProvider>
  );
}
