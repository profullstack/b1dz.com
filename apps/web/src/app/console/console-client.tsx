'use client';

import { useCallback, useState } from 'react';
import { useSourceState } from '@/lib/use-source-state';
import { StatusBar } from './status-bar';
import { PositionsTable } from './positions-table';
import { DexPositionsTable } from './dex-positions-table';
import { PumpfunPanel } from './pumpfun-panel';
import { HoldingsPanel } from './holdings-panel';
import { SpreadsTable } from './spreads-table';
import { FooterTabs } from './footer-tabs';
import { ChartsPanel } from './charts-panel';
import { TickerProvider } from '@/components/ticker/ticker';

export function ConsoleClient({ userId }: { userId: string }) {
  const bundle = useSourceState(userId);
  const [bump, setBump] = useState(0);
  const onMutate = useCallback(() => setBump((b) => b + 1), []);

  return (
    <TickerProvider signedIn loginHref="/login?next=/console">
    <div key={bump}>
      <StatusBar
        arb={bundle.arb}
        trade={bundle.trade}
        settings={bundle.settings}
        loading={bundle.loading}
        onMutate={onMutate}
      />
      <div className="space-y-4 p-4">
        <ChartsPanel arb={bundle.arb} trade={bundle.trade} />
        <PositionsTable trade={bundle.trade} />
        <DexPositionsTable trade={bundle.trade} />
        <PumpfunPanel pumpfun={bundle.pumpfun} />
        <div className="grid gap-4 lg:grid-cols-2">
          <SpreadsTable arb={bundle.arb} />
          <HoldingsPanel arb={bundle.arb} trade={bundle.trade} />
        </div>
        <FooterTabs arb={bundle.arb} trade={bundle.trade} pipeline={bundle.pipeline} />
        {bundle.error && (
          <p className="text-xs text-red-400">error: {bundle.error}</p>
        )}
      </div>
    </div>
    </TickerProvider>
  );
}
