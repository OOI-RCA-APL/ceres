import { adminMenu, expect, login, test } from './fixtures'

test.describe('engine page', () => {
  test('shows the version, the disks and the database', async ({ admin, page }) => {
    await login(page, admin)

    await adminMenu(page).click()
    const counted = page.waitForResponse(
      (response) =>
        response.url().includes('/api/logs/count') && response.url().includes('every=day'),
    )
    await page.getByRole('menuitem', { name: 'Engine' }).click()

    expect((await counted).status()).toBe(200)
    await expect(page).toHaveURL(/\/engine$/)
    await expect(page.getByText(/Version \d/)).toBeVisible()
    const disks = page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: 'Disks' }) })
    await expect(disks.getByRole('progressbar').first()).toBeVisible()
    await expect(page.getByText(/Size: \d/)).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Records' })).toBeVisible()
  })

  test('picking a user in a usage table charts it', async ({ admin, page }) => {
    await login(page, admin)
    await page.goto('/engine')

    const cpu = page.locator('section').filter({ has: page.getByRole('heading', { name: 'CPU' }) })
    await cpu.getByRole('button', { name: 'Engine' }).click()

    await expect(cpu.getByRole('tab', { name: 'Chart' })).toHaveAttribute('aria-selected', 'true')
    // The table slides out of reach once the chart shows.
    await expect(cpu.locator('[inert]').getByRole('button', { name: 'Engine' })).toHaveCount(1)
    await cpu.getByRole('tab', { name: 'Table' }).click()
    await expect(cpu.locator('[inert]').getByRole('button', { name: 'Engine' })).toHaveCount(0)
  })
})

test.describe('component metrics', () => {
  test('a procedure call shows in its component\'s "Metrics" section', async ({ engine, page }) => {
    await login(page, await engine.createUser('metrics', { admin: true }))
    await page.goto('/components/@device')
    await page.getByRole('button', { name: 'Echo' }).click()
    // A query's button shows its result in a dialog.
    await page
      .getByRole('dialog', { name: 'Echo' })
      .getByRole('button', { name: 'Close' })
      .first()
      .click()

    // The engine counts the call at its next measurement, a few seconds away.
    await expect
      .poll(
        async () => {
          const response = await page.request.get('/api/components/@device/metrics')
          return JSON.stringify(await response.json())
        },
        { timeout: 20_000 },
      )
      .toContain('"echo"')
    await page.getByRole('button', { name: 'Details' }).click()
    await page.getByRole('button', { name: 'Metrics' }).click()

    const row = page.getByRole('row').filter({ hasText: 'echo' })
    await expect(row).toContainText('Procedure')
  })
})
