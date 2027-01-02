import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadJson, saveJson } from '../../src/platform/storage';

describe('storage', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('round-trips JSON, and returns the fallback for a missing or corrupt value', () => {
    const m = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => m.set(k, v) });
    saveJson('k', { city: 'São Paulo 東京' });
    expect(loadJson('k', null)).toEqual({ city: 'São Paulo 東京' });
    expect(loadJson('gone', 7)).toBe(7);
    m.set('bad', '{');
    expect(loadJson('bad', 7)).toBe(7);
  });

  it('survives a browser that denies storage', () => {
    const deny = () => { throw new Error('denied'); };
    vi.stubGlobal('localStorage', { getItem: deny, setItem: deny });
    expect(() => saveJson('k', 1)).not.toThrow();
    expect(loadJson('k', 7)).toBe(7);
  });
});
