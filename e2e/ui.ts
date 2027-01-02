import { expect, type Page } from '@playwright/test';

/**
 * The app at `query` (Berlin by default), past the "Tap to tune in" gate: start() has bound the controls and the drag.
 * The start's whole globe is skipped (?intro=0): the map is at the place from the tap on (e2e/intro.spec.ts has the globe).
 */
export async function tuneIn(page: Page, query = '?place=Berlin'): Promise<void> {
  await page.goto(`/${noIntro(query)}`);
  await page.click('#start');
  await expect(page.locator('#gate')).toBeHidden();
}

/** `query` with intro=0 added, so the start skips the whole globe and the dive (src/app/intro.ts). */
export function noIntro(query: string): string {
  return query.includes('intro=') ? query : `${query}${query.includes('?') ? '&' : '?'}intro=0`;
}
