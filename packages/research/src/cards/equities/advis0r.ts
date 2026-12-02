/** Company > advis0r: the advis0r.com research report for one stock. */
import { reportAgeDays, stockPageUrl, type Advis0rTickerReport } from '@b1dz/advis0r-client';
import { ADVIS0R, advis0rTicker } from '../../lib/advis0r.js';
import type { Block, CardDef, CardResult, Row } from '../../types.js';
import { SYMBOL, symbolOf } from './util.js';

const MAX_SOURCES = 8;

function ageLabel(days: number | null): string {
  if (days === null) return 'unknown';
  if (days < 1) return `${Math.max(1, Math.round(days * 24))} h`;
  return `${days.toFixed(1)} days`;
}

function bullets(items: string[]): string {
  return items.map((s) => `• ${s}`).join('\n');
}

/** Report -> card blocks. Exported for tests. */
export function advis0rCardResult(r: Advis0rTickerReport, now: number): CardResult {
  const age = reportAgeDays(r, now);
  const blocks: Block[] = [
    {
      kind: 'stats',
      title: r.companyName ? `${r.symbol} · ${r.companyName}` : r.symbol,
      items: [
        { label: 'advis0r score', value: r.overallScore, format: 'num', digits: 1 },
        { label: 'Confidence', value: r.confidence, format: 'num', digits: 0 },
        { label: 'Technical score', value: r.technicalScore, format: 'num', digits: 1 },
        { label: 'Classification', value: r.classification || null },
        { label: 'Last price', value: r.lastPrice, format: 'usd' },
        { label: 'Report age', value: ageLabel(age) },
      ],
    },
  ];
  if (r.analysis) {
    const by = r.analysis.model ? `${r.analysis.provider} · ${r.analysis.model}` : r.analysis.provider;
    blocks.push({ kind: 'text', title: `Thesis (${by})`, text: r.analysis.thesis });
    if (r.analysis.catalysts.length) blocks.push({ kind: 'text', title: 'Catalysts', text: bullets(r.analysis.catalysts.slice(0, 6)) });
    if (r.analysis.risks.length) blocks.push({ kind: 'text', title: 'Risks', text: bullets(r.analysis.risks.slice(0, 6)) });
  }
  if (r.sources.length) {
    blocks.push({
      kind: 'table',
      title: 'Newest sources',
      columns: [
        { key: 'date', label: 'Published', format: 'date' },
        { key: 'title', label: 'Title', maxWidth: 80 },
        { key: 'publisher', label: 'Publisher', maxWidth: 22 },
        { key: 'url', label: 'Link', maxWidth: 60 },
      ],
      rows: r.sources.slice(0, MAX_SOURCES).map((s): Row => ({ date: s.publishedAt || null, title: s.title, publisher: s.publisher || null, url: s.url })),
    });
  }
  const page = stockPageUrl(r.symbol);
  blocks.push({ kind: 'text', title: 'Full report', text: page });
  const notes = [
    'advis0r score and confidence are 0-100. The b1dz equities trader reads this report before a buy (Settings > Equities > advis0r research overlay).',
  ];
  if (r.delayed) notes.push('Price is delayed.');
  if (r.disclaimer) notes.push(r.disclaimer.replace(/\s+/g, ' '));
  return { blocks, sourceUrl: page, asOf: r.reportGeneratedAt ?? undefined, notes };
}

const research: CardDef = {
  id: 'equities.advis0r',
  title: 'advis0r research',
  source: ADVIS0R,
  description: 'advis0r.com report: overall score, confidence, technical score, thesis, catalysts, risks and the newest sources.',
  params: [SYMBOL],
  async run(ctx, params) {
    const symbol = symbolOf(params);
    return advis0rCardResult(await advis0rTicker(ctx, symbol), ctx.now().getTime());
  },
};

export const advis0rCards: CardDef[] = [research];
