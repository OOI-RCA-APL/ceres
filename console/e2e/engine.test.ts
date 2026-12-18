import { expect, login, test } from './fixtures'

test.describe('engine page', () => {
  test('shows the version, the disks and the database', async ({ admin, page }) => {
    await login(page, admin)

    const counted = page.waitForResponse(
      (response) =>
        response.url().includes('/api/logs/count') && response.url().includes('every=month'),
    )
    await page.locator('aside').getByRole('link', { name: 'Engine', exact: true }).click()

    expect((await counted).status()).toBe(200)
    await expect(page).toHaveURL(/\/engine$/)
    const section = (name: string) =>
      page.locator('section').filter({ has: page.getByRole('heading', { name, exact: true }) })
    await expect(section('Engine').getByRole('row', { name: /Ceres \d/ })).toBeVisible()
    await expect(section('Engine').getByRole('row', { name: /Python cpython-/ })).toBeVisible()
    await expect(section('Disks').getByRole('progressbar').first()).toBeVisible()
    await expect(section('Database').getByRole('row', { name: /Total \d/ })).toBeVisible()
  })

  test('opens for a user who is not an administrator, without reload', async ({ engine, page }) => {
    await login(page, await engine.createUser('reader'))

    const measured = page.waitForResponse((response) =>
      response.url().includes('/api/engine/metrics'),
    )
    await page.locator('aside').getByRole('link', { name: 'Engine', exact: true }).click()

    expect((await measured).status()).toBe(200)
    await expect(page.getByRole('heading', { name: 'CPU', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Reload Configuration' })).toHaveCount(0)
  })

  test('lists the engine jobs and exporters, rebuilt only by administrators', async ({
    admin,
    engine,
    page,
  }) => {
    await login(page, await engine.createUser('reader'))
    await page.goto('/engine')

    const maintenance = page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: 'Maintenance', exact: true }) })
    await expect(maintenance.getByText('hourly-echo')).toBeVisible()
    await expect(maintenance.getByText(/Calls @device Schedule "0 \* \* \* \*"/)).toBeVisible()
    await expect(maintenance.getByText('logs', { exact: true })).toBeVisible()
    await expect(maintenance.getByRole('button', { name: 'Rebuild' })).toBeDisabled()
    await expect(maintenance.getByRole('button', { name: 'Play Back' })).toHaveCount(0)

    await login(page, admin)
    await page.goto('/engine')
    await expect(maintenance.getByRole('button', { name: 'Rebuild' })).toBeEnabled()
  })

  test('picking a record kind charts it', async ({ admin, page }) => {
    await login(page, admin)
    await page.goto('/engine')

    const database = page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: 'Database' }) })
    await database.getByRole('button', { name: 'Logs' }).click()

    await expect(database.getByRole('tab', { name: 'Chart' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await expect(database.getByRole('button', { name: 'Period' })).toHaveText('Over Time')

    const measure = database.getByRole('button', { name: 'Measure' })
    await measure.click()
    await page.getByRole('option', { name: 'Size' }).click()
    await expect(measure).toHaveText('Size')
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

  test('copies a card onto a chosen workspace in the view it shows', async ({ engine, page }) => {
    await engine.ceres('workspaces', 'create', '--name', 'Wall', '--scope', '@')
    await login(page, await engine.createUser('copier', { admin: true }))
    await page.goto('/engine')

    const cpu = page.locator('section').filter({ has: page.getByRole('heading', { name: 'CPU' }) })
    await cpu.getByRole('tab', { name: 'Chart' }).click()
    await cpu.getByRole('button', { name: 'Add To Workspace' }).click()
    await page.getByRole('dialog', { name: 'Add "CPU" to Workspace' }).getByText('Wall').click()

    await expect(page).toHaveURL(/\/workspaces\/[^/]+$/)
    await expect(page.getByRole('tab', { name: /Wall/ })).toHaveAttribute('aria-selected', 'true')
    const copy = page.locator('[data-widget-id]').filter({ hasText: 'CPU' })
    await expect(copy.locator('.echarts, canvas').first()).toBeVisible()
  })

  test("the span chosen here carries to a component's statistics", async ({ engine, page }) => {
    await login(page, await engine.createUser('span', { admin: true }))
    await page.goto('/engine')

    const measured = page.waitForResponse((response) =>
      response.url().includes('/api/engine/metrics'),
    )
    await page.getByRole('button', { name: 'Statistics Span' }).click()
    await page.getByRole('option', { name: 'Last Week' }).click()
    expect((await measured).status()).toBe(200)

    await page.getByRole('link', { name: '@device' }).click()
    await page.getByRole('button', { name: 'Details' }).click()
    await page.getByRole('button', { name: 'Metrics' }).click()
    await expect(page.getByRole('button', { name: 'Statistics Span' })).toHaveText('Last Week')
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

    // The Records section is closed, so the only copy offered is the Metrics section's.
    await page
      .getByRole('complementary', { name: 'Details' })
      .getByRole('button', { name: 'Add To Workspace' })
      .click()
    const copy = page.locator('[data-widget-id]').filter({ hasText: 'Metrics' })
    await expect(copy.getByRole('row', { name: /^Runs \(echo\).* 1 1$/ })).toBeVisible()
  })
})
