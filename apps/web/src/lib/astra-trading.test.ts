import { describe, expect, it } from 'vitest';
import { astraLessonLink, astraLessonHref, astraSourceHref, hasAstraAccess, isAstraLesson } from './astra-trading';

describe('Astra Trading access', () => {
  const end = '2026-12-31T14:30:00.000Z';
  const active = { status: 'active', paid_until: end };
  const expiry = Date.parse(end);

  it('requires an active row and a future expiry', () => {
    expect(hasAstraAccess(active, expiry - 1)).toBe(true);
    expect(hasAstraAccess(active, expiry)).toBe(false);
    expect(hasAstraAccess({ ...active, status: 'disabled' }, expiry - 1)).toBe(false);
    expect(hasAstraAccess({ ...active, paid_until: null }, expiry - 1)).toBe(false);
    expect(hasAstraAccess(null, expiry - 1)).toBe(false);
  });
});

describe('Astra Trading lesson links', () => {
  it('keeps translated and relative lessons inside the library', () => {
    expect(astraLessonLink('../strategies/README.md#equities', 'learning-map/README.md')).toBe(`${astraLessonHref('strategies/README.md')}#lesson-equities`);
    expect(astraLessonLink('../README.ja.md', 'learning-map/README.md')).toBe(astraLessonHref('README.ja.md'));
    expect(astraLessonLink('../risk', 'learning-map/README.md')).toBe(astraLessonHref('risk/README.md'));
  });

  it('pins source code links and rejects paths outside the lesson list', () => {
    expect(astraLessonLink('../code/qtlib.py', 'learning-map/README.md')).toBe(astraSourceHref('code/qtlib.py'));
    expect(isAstraLesson('../README.md')).toBe(false);
    expect(isAstraLesson('code/qtlib.py')).toBe(false);
    expect(astraLessonLink('%ZZ.md', 'README.md')).toBe('');
  });
});
