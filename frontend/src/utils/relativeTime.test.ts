import { expect, it } from 'vitest';
import { relativeTime } from './relativeTime';

it('formats recent and older times', () => {
  const now = Date.parse('2026-12-09T12:00:00Z');
  expect(relativeTime('2026-12-09T11:59:40Z', now)).toBe('just now');
  expect(relativeTime('2026-12-09T11:57:00Z', now)).toBe('3 min ago');
  expect(relativeTime('2026-12-08T12:00:00Z', now)).toBe('1 d ago');
});
