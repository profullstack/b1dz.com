'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';

type Channel = 'email' | 'sms';
type Contact = { channel: Channel; address: string; notify_since: string | null };
const endpoint = '/api/astra-trading/offer';
const label = { email: 'Email', sms: 'Text message' };
const button = 'rounded-md border border-zinc-700 px-3 py-2 text-sm hover:border-orange-400 disabled:opacity-50';
const field = 'min-w-0 rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100';

export function AstraAlertSettings({ newsletter, waived, alerts }: { newsletter: boolean; waived: boolean; alerts: boolean }) {
  const router = useRouter();
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [medium, setMedium] = useState<Channel>('email');
  const [address, setAddress] = useState('');
  const [code, setCode] = useState('');
  const [checking, setChecking] = useState<Channel | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  async function load() {
    const response = await fetch(endpoint, { cache: 'no-store' });
    if (!response.ok) throw new Error('Alert settings are temporarily unavailable');
    const settings = await response.json() as { contacts: Contact[]; channels: Channel[] };
    setContacts(settings.contacts);
    setChannels(settings.channels);
  }

  useEffect(() => {
    void load().catch((failure: Error) => setError(failure.message));
  }, []);

  async function action(input: Record<string, unknown>, onSuccess: () => void, confirmation: string) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
      if (!response.ok) throw new Error((await response.json().catch(() => null))?.error ?? 'Please try again');
      onSuccess();
      setMessage(confirmation);
      await load();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (checking) {
      void action({ action: 'verify-code', channel: checking, code }, () => {
        setChecking(null);
        setAddress('');
        setCode('');
        router.refresh();
      }, 'Contact verified.');
    } else {
      void action({ action: 'request-code', channel: medium, address }, () => setChecking(medium), 'Check your messages for the six-digit code.');
    }
  }

  const email = contacts.find(({ channel }) => channel === 'email');
  const selected = contacts.find(({ notify_since }) => notify_since)?.channel ?? '';
  const canVerify = channels.includes(medium) && (alerts || medium === 'email');

  return (
    <section id="alerts" className="mt-6 space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4" aria-label="Newsletter and alerts">
      {newsletter && (
        <div>
          <h2 className="font-semibold">Newsletter fee waiver</h2>
          <p className="mt-1 text-sm text-zinc-400">
            {waived ? 'Your monthly fee is waived while your Profullstack newsletter subscription stays active.'
              : 'Subscribe to the Profullstack newsletter, confirm your subscription, then verify the same email address here.'}
          </p>
          {!waived && (
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <a className={button} href="https://pit.world/subscribe?site=b1dz.com" target="_blank" rel="noreferrer">Subscribe to the newsletter</a>
              {email && <button className={button} type="button" disabled={busy}
                onClick={() => { void action({ action: 'verify-newsletter' }, () => router.refresh(), 'Newsletter subscription verified.'); }}>
                Check subscription
              </button>}
            </div>
          )}
        </div>
      )}
      {alerts && (
        <div>
          <h2 className="font-semibold">Agent alerts</h2>
          <p className="mt-1 text-sm text-zinc-400">Your b1dz inbox shows fills, allocation changes, data interruptions and pauses. Choose one optional external channel for up to one alert a day.</p>
          <label className="mt-3 flex flex-wrap items-center gap-2 text-sm">
            Deliver alerts by
            <select className={field} value={selected} disabled={busy} onChange={(event) => {
              void action({ action: 'notify', channel: event.target.value || null, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }, () => {}, 'Alert delivery preference saved.');
            }}>
              <option value="">Web inbox only</option>
              {contacts.filter((contact) => channels.includes(contact.channel)).map((contact) => (
                <option key={contact.channel} value={contact.channel}>{label[contact.channel]} · {contact.address}</option>
              ))}
            </select>
          </label>
        </div>
      )}
      {canVerify && (
        <form onSubmit={verify} className="flex flex-wrap items-end gap-2">
          {checking ? (
            <label className="grid gap-1 text-sm">Verification code
              <input className={field} required value={code} onChange={(event) => setCode(event.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={6} />
            </label>
          ) : (
            <>
              {alerts && channels.length > 1 && (
                <label className="grid gap-1 text-sm">Contact type
                  <select className={field} value={medium} onChange={(event) => { setMedium(event.target.value as Channel); setAddress(''); }}>
                    {channels.map((channel) => <option value={channel} key={channel}>{label[channel]}</option>)}
                  </select>
                </label>
              )}
              <label className="grid gap-1 text-sm">{medium === 'email' ? 'Email address' : 'Phone with country code'}
                <input className={field} required maxLength={254} type={medium === 'email' ? 'email' : 'tel'} value={address}
                  onChange={(event) => setAddress(event.target.value)} autoComplete={medium === 'email' ? 'email' : 'tel'} />
              </label>
            </>
          )}
          <button className={button} disabled={busy}>{checking ? 'Verify code' : 'Send verification code'}</button>
          {checking && <button className={button} type="button" onClick={() => setChecking(null)}>Change contact</button>}
        </form>
      )}
      {message && <p role="status" className="text-sm text-emerald-300">{message}</p>}
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
    </section>
  );
}
