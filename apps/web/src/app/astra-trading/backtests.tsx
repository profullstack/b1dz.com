import Link from 'next/link';
import snapshot from '@/data/astra-trading-backtests.json';
import { ASTRA_ARCHIVE, astraLessonHref, astraSourceHref } from '@/lib/astra-trading';

const linkClass = 'text-orange-400 hover:text-orange-300 hover:underline';
const headerClass = 'px-3 py-2 text-right font-medium';
const cellClass = 'whitespace-nowrap px-3 py-2 text-right tabular-nums';

function percent(value: number): string {
  return `${value.toFixed(2)}%`;
}

export function AstraBacktests() {
  const comparison = snapshot.results.find((run) => run.decomposition);

  return (
    <div className="mt-6 space-y-7">
      <section aria-labelledby="synthetic-runs">
        <h2 id="synthetic-runs" className="text-2xl font-semibold">Synthetic backtest results</h2>
        <p className="mt-2 max-w-2xl text-sm text-zinc-400">
          These example runs use the scripts’ default settings and simulated daily prices. The holdout is the last 30% of each run.
        </p>
        <div className="mt-4 overflow-x-auto rounded-xl border border-zinc-800" tabIndex={0} role="region" aria-labelledby="synthetic-runs">
          <table className="w-full text-sm">
            <thead className="bg-zinc-900 text-zinc-300">
              <tr>
                <th scope="col" rowSpan={2} className="px-3 py-2 text-left font-medium">Strategy script</th>
                <th scope="colgroup" colSpan={3} className="px-3 py-2 text-center font-medium">Full sample</th>
                <th scope="colgroup" colSpan={3} className="px-3 py-2 text-center font-medium">Holdout</th>
              </tr>
              <tr>
                <th scope="col" className={headerClass}>Gross CAGR</th>
                <th scope="col" className={headerClass}>Net CAGR</th>
                <th scope="col" className={headerClass}>Net Sharpe</th>
                <th scope="col" className={headerClass}>Starts</th>
                <th scope="col" className={headerClass}>Net CAGR</th>
                <th scope="col" className={headerClass}>Net Sharpe</th>
              </tr>
            </thead>
            <tbody>
              {snapshot.results.map(({ script, title, full, gross, holdout, holdoutStart }) => full && gross && holdout && (
                <tr key={script} className="border-t border-zinc-800">
                  <th scope="row" className="min-w-40 px-3 py-2 text-left font-medium"><a href={astraSourceHref(script)} className={linkClass}>{title}</a></th>
                  <td className={cellClass}>{percent(gross.cagr)}</td>
                  <td className={cellClass}>{percent(full.cagr)}</td>
                  <td className={cellClass}>{full.sharpe.toFixed(2)}</td>
                  <td className={cellClass}>{holdoutStart}</td>
                  <td className={cellClass}>{percent(holdout.cagr)}</td>
                  <td className={cellClass}>{holdout.sharpe.toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {comparison?.decomposition && (
        <section aria-labelledby="overnight-results">
          <h2 id="overnight-results" className="text-lg font-semibold"><a href={astraSourceHref(comparison.script)} className={linkClass}>{comparison.title}</a></h2>
          <p className="mt-1 text-sm text-zinc-400">This script breaks down simulated returns before trading costs over the full sample.</p>
          <table className="mt-2 max-w-md text-sm">
            <thead>
              <tr>
                <th scope="col" className="px-3 py-2 text-left font-medium">Session</th>
                <th scope="col" className={headerClass}>CAGR</th>
                <th scope="col" className={headerClass}>Sharpe</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(comparison.decomposition).map(([name, stats]) => (
                <tr key={name} className="border-t border-zinc-800">
                  <th scope="row" className="px-3 py-2 text-left font-normal">{name}</th>
                  <td className={cellClass}>{percent(stats.cagr)}</td>
                  <td className={cellClass}>{stats.sharpe.toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section className="squircle rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-4" aria-labelledby="run-backtests">
        <h2 id="run-backtests" className="text-lg font-semibold">Run the Python scripts</h2>
        <p className="mt-2 text-sm text-zinc-300">
          <a href={ASTRA_ARCHIVE} className={linkClass}>Download the source and all 13 scripts</a> and follow the{' '}
          <Link href={astraLessonHref('code/README.md')} className={linkClass}>Python setup guide</Link>.
          These runs used NumPy {snapshot.numpy} and pandas {snapshot.pandas}.
        </p>
        <pre className="mt-3 overflow-x-auto rounded-lg bg-zinc-950 p-3 text-sm"><code>python code/strategies/time_series_momentum.py --synthetic</code></pre>
        <p className="mt-2 text-sm text-zinc-400">To test a strategy in b1dz, use the <Link href="/store/build" className={linkClass}>strategy builder</Link>.</p>
      </section>
    </div>
  );
}
