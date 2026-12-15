'use client';

import { useEffect, useState } from 'react';

const pad = (n: number) => String(Math.max(0, n)).padStart(2, '0');

function parts(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return [
    { label: 'Days', value: pad(Math.floor(s / 86_400)) },
    { label: 'Hours', value: pad(Math.floor((s % 86_400) / 3600)) },
    { label: 'Min', value: pad(Math.floor((s % 3600) / 60)) },
    { label: 'Sec', value: pad(s % 60) },
  ];
}

/**
 * Founding member pricing: a live countdown to when the discount ends. The
 * server decides the price; this only counts down and, once the deadline
 * passes in the visitor's browser, says the offer has ended.
 */
export function FoundingBanner({ endsAt, discountPct }: { endsAt: string; discountPct: number }) {
  const end = Date.parse(endsAt);
  // null until mounted, so the server render and the first client render match.
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const ended = now !== null && now >= end;
  const endDate = new Date(end).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

  return (
    <section className="relative overflow-hidden rounded-xl border border-orange-600/40 bg-orange-500/[0.05] p-6 text-center shadow-[0_0_40px_rgba(249,115,22,0.08)] sm:p-8">
      <span className="inline-flex items-center gap-2 rounded-full border border-orange-500/40 bg-orange-500/10 px-3 py-1 text-xs font-bold uppercase tracking-wider text-orange-400">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-orange-400" /> Founding member pricing
      </span>
      <h2 className="mt-4 text-3xl font-bold sm:text-4xl">{discountPct}% off Pro, for a limited time</h2>
      {ended ? (
        <p className="mt-4 text-zinc-400">Founding member pricing has ended. Reload for current prices.</p>
      ) : (
        <>
          <p className="mx-auto mt-3 max-w-xl text-sm text-zinc-300 sm:text-base">
            Buy Pro days at the founding price until {endDate} (UTC). Passes stack, so you can buy as much time as you want at this price before it ends.
          </p>
          <div className="mt-6 flex justify-center gap-3 sm:gap-5" aria-label="Time left at the founding price">
            {parts(now === null ? 0 : end - now).map((p) => (
              <div key={p.label} className="flex flex-col items-center">
                <div className="flex h-14 w-14 items-center justify-center rounded-lg border border-zinc-800 bg-black/40 sm:h-16 sm:w-16">
                  <span className="font-mono text-xl font-bold tabular-nums sm:text-2xl">{now === null ? '--' : p.value}</span>
                </div>
                <span className="mt-2 text-xs uppercase tracking-wider text-zinc-500">{p.label}</span>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
