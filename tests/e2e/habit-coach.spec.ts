import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from './fixtures/networkGuard';
import { createHabitCoach } from '../../server/proactive/habitCoach.mjs';

for (const shell of ['classic', 'presence'] as const) {
  test(`Habit Coach detects a calendar routine and asks before coaching in ${shell}`, async ({ page, networkGuard }) => {
    networkGuard.intercept('fonts.googleapis.com', 'accounts.google.com');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-habit-ui-'));
    let at = Date.parse('2026-12-01T09:15:00Z');
    const coach = createHabitCoach({ statePath: path.join(dir, 'habits.json'), atomicWriteFile: fs.writeFile,
      timeZone: 'UTC', now: () => at });
    try {
      await page.addInitScript(version => {
        localStorage.setItem('jasper-first-run-setup-v1', 'complete');
        localStorage.setItem('jasper-ui-shell-version-v1', version);
        localStorage.setItem('jasper.orbMode', '0');
      }, shell);
      await page.route('**/habit-coach', async route => {
        const cmd = route.request().postDataJSON();
        const result = await coach.dashboard(cmd);
        await route.fulfill({ json: { ok: true, ...result, watchEnabled: true } });
      });
      await page.goto('/?ui=' + shell);
      const navigate = async (name: string) => {
        if (shell === 'classic') {
          await page.getByRole('navigation', { name: 'Dashboard sections' }).getByRole('button', { name, exact: true }).click();
        } else {
          await page.getByRole('button', { name: 'Search Jasper' }).click();
          await page.getByLabel('Search destinations and actions').fill(name);
          await page.getByRole('dialog').getByRole('button', { name: new RegExp('^' + (name === 'Calendar' ? 'Schedule' : name)) }).click();
        }
      };
      await navigate('Tasks');
      const panel = page.getByRole('region', { name: 'Habit Coach', exact: true });
      const learn = panel.getByRole('checkbox', { name: 'Learn routines on this device' });
      await expect(learn).not.toBeChecked();
      await learn.click();
      await expect(learn).toBeChecked();
      for (let i = 0; i < 3; i++) {
        at += 86_400_000;
        const observed = page.waitForResponse(r => r.url().endsWith('/habit-coach') && r.request().postDataJSON()?.op === 'observe');
        await navigate('Calendar');
        await observed;
        await navigate('Tasks');
        await expect(panel.getByText(new RegExp(i + 1 + ' observed day'))).toBeVisible();
        if (i < 2) await expect(panel.getByRole('button', { name: 'Approve habit' })).toHaveCount(0);
      }
      await panel.getByRole('button', { name: 'Approve habit' }).click();
      const rule = panel.getByRole('checkbox', { name: 'Reminder at 9 AM' });
      await expect(rule).toBeChecked();
      await rule.click(); await expect(rule).not.toBeChecked();
      await rule.click(); await expect(rule).toBeChecked();
      await panel.getByText('Habit Coach settings', { exact: true }).click();
      await panel.getByRole('checkbox', { name: /Quiet mode/ }).click();
      await expect(panel.getByText(/Quiet mode is on/)).toBeVisible();
      await panel.getByRole('combobox').selectOption('7');
      await expect(panel.getByRole('combobox')).toHaveValue('7');
      await panel.getByRole('checkbox', { name: /Quiet mode/ }).click();
      await expect(panel.getByText(/Proactive watch can show/)).toBeVisible();
      at += 86_400_000;
      const notices: unknown[] = [];
      await coach.tick({ watchEnabled: true, notify: alert => notices.push(alert) });
      expect(notices).toHaveLength(1);
      await page.reload(); await navigate('Tasks');
      await panel.getByRole('button', { name: 'Helpful' }).click();
      await expect(panel.getByRole('button', { name: 'Helpful' })).toHaveCount(0);
      expect((await coach.dashboard()).history[0].outcome).toBe('accepted');
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  });
}
