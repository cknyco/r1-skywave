import { expect, test } from '@playwright/test';
import { fakeStreams, offline } from './net';
import { noIntro } from './ui';

// An old phone is several times slower than a desktop: "next" must still show the new station at once.
// Nothing leaves localhost: map tiles come from a fixture and streams are faked (e2e/net.ts).
test('next shows the new station or place within 500 ms at 6x CPU throttling', async ({ page }) => {
  test.setTimeout(60000);   // generous overall budget; the per-step budget below stays tight
  await offline(page);
  await fakeStreams(page);
  await page.goto(`/${noIntro('?place=Berlin')}`);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  await page.click('#start');
  await expect(page.locator('#now .name')).toHaveClass(/live/, { timeout: 15000 });

  for (let i = 0; i < 5; i++) {
    // Clicked and polled inside one page.evaluate, so no CDP round trip falls inside the measured window.
    const step = await page.evaluate(() => new Promise<{ ms: number; changed: boolean }>(resolve => {
      const text = () => document.getElementById('now')!.textContent;
      const before = text(), t0 = performance.now();
      document.getElementById('bnext')!.click();
      const check = () => {
        const ms = performance.now() - t0, changed = text() !== before;
        if (changed || ms >= 500) resolve({ ms, changed }); else setTimeout(check, 10);
      };
      check();
    }));
    test.info().annotations.push({ type: 'step-ms', description: step.ms.toFixed(1) });
    expect(step.changed).toBe(true);
    expect(step.ms).toBeLessThan(500);
  }
  await cdp.detach().catch(() => {});
});
