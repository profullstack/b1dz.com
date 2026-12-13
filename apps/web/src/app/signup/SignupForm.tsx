'use client';
import { useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import type { GuardProps } from '@/lib/auth-form-guard';
import { ProfileFields } from '@profullstack/profile/react';
import type { ProfileField } from '@profullstack/profile';
import { CoinpaySigninButton } from '@/components/coinpay-signin-button';

// Email has its own input above; the package renders the other five.
const PROFILE_FIELDS: ProfileField[] = ['first_name', 'last_name', 'company_domain', 'job_title', 'linkedin_url'];

export function SignupForm({ token, tokenName, honeypotName, next }: GuardProps & { next: string }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<ProfileField, string>>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // The token proves this page was rendered; the honeypot is a field no
  // person can see, so anything in it came from a bot filling every input.
  function guardBody(form: HTMLFormElement): Record<string, string> {
    const out: Record<string, string> = {};
    if (tokenName && token) out[tokenName] = token;
    if (honeypotName) out[honeypotName] = (form.elements.namedItem(honeypotName) as HTMLInputElement | null)?.value ?? '';
    return out;
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null); setMessage(null); setFieldErrors({});
    const form = e.currentTarget as HTMLFormElement;
    const fd = new FormData(form);
    const profile = Object.fromEntries(PROFILE_FIELDS.map((k) => [k, String(fd.get(k) ?? '')]));
    try {
      const res = await fetch('/api/auth/signup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password, ...profile, ...guardBody(form), next }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFieldErrors(data.errors ?? {});
        setError(data.errors?.email || data.error || 'Signup failed');
        setBusy(false);
        return;
      }
      if (data.needsEmailConfirmation) {
        setMessage('Check your email to confirm your account, then sign in.');
        setBusy(false);
        return;
      }
      window.location.assign(next);
    } catch {
      setError('Network error'); setBusy(false);
    }
  }

  return (
    <main className="min-h-screen flex items-center justify-center px-4">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <Link href="/">
            <Image src="/logo.svg" alt="b1dz" width={48} height={48} className="mx-auto mb-3" />
          </Link>
          <h1 className="text-2xl font-bold">Create your <span className="bg-gradient-to-r from-orange-400 to-amber-500 bg-clip-text text-transparent">b1dz</span> account</h1>
          <p className="text-sm text-zinc-400 mt-1">Start trading in minutes</p>
        </div>
        <CoinpaySigninButton next={next} />
        <form onSubmit={onSubmit} className="space-y-4">
          {honeypotName && (
            <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px', width: 1, height: 1, overflow: 'hidden' }}>
              <label>Leave this empty<input type="text" name={honeypotName} tabIndex={-1} autoComplete="off" defaultValue="" /></label>
            </div>
          )}
          <div>
            <label className="block text-sm text-zinc-400 mb-1">Email</label>
            <input className="w-full bg-zinc-900 border border-zinc-700 focus:border-orange-500 rounded-lg px-4 py-2.5 outline-none transition"
              type="email" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
          </div>
          <ProfileFields fields={PROFILE_FIELDS} idPrefix="signup-" errors={fieldErrors} />
          <div>
            <label className="block text-sm text-zinc-400 mb-1">Password</label>
            <input className="w-full bg-zinc-900 border border-zinc-700 focus:border-orange-500 rounded-lg px-4 py-2.5 outline-none transition"
              type="password" placeholder="8+ characters" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} />
          </div>
          {error && <div className="text-red-400 text-sm bg-red-400/10 border border-red-400/20 rounded-lg px-3 py-2">{error}</div>}
          {message && <div className="text-emerald-400 text-sm bg-emerald-400/10 border border-emerald-400/20 rounded-lg px-3 py-2">{message}</div>}
          <button className="w-full bg-gradient-to-r from-orange-500 to-amber-500 hover:from-orange-400 hover:to-amber-400 text-black font-semibold rounded-lg px-4 py-2.5 transition disabled:opacity-50"
            disabled={busy} type="submit">{busy ? 'Creating account...' : 'Create account'}</button>
        </form>
        <p className="text-sm text-zinc-500 mt-6 text-center">
          Already have an account? <Link className="text-orange-400 hover:text-orange-300" href={next === '/dashboard' ? '/login' : `/login?next=${encodeURIComponent(next)}`}>Sign in</Link>
        </p>
      </div>
    </main>
  );
}
