import { expect, login, test } from './fixtures'

test.describe('Home', () => {
  test('offers pinned and recent workspaces while no dashboard is set', async ({
    engine,
    page,
  }) => {
    await engine.ceres('workspaces', 'create', '--name', 'Bench', '--scope', '@')
    await login(page, await engine.createUser('chooser', { admin: true }))

    await expect(page.getByRole('link', { name: 'Open Workspaces' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Choose Dashboard' })).toBeVisible()
  })

  test('shows a global dashboard, switching between several', async ({ engine, page }) => {
    for (const name of ['Alpha Board', 'Beta Board']) {
      await engine.ceres('workspaces', 'create', '--name', name, '--scope', '@')
      await engine.ceres(
        'workspaces',
        'update',
        '--where',
        `name eq "${name}"`,
        '--set',
        '{global_dashboard: true}',
        '--no-confirm',
      )
    }

    await login(page, await engine.createUser('watcher'))
    const switcher = page.getByRole('navigation', { name: 'Dashboards' })
    await expect(switcher.getByRole('tab', { name: 'Alpha Board' })).toHaveAttribute(
      'aria-selected',
      'true',
    )

    await switcher.getByRole('tab', { name: 'Beta Board' }).click()
    await expect(switcher.getByRole('tab', { name: 'Beta Board' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    // In-app, since a reload within the stored choice's short write delay would lose it.
    await page.locator('aside').getByRole('link', { name: 'Engine' }).click()
    await page.getByRole('navigation', { name: 'breadcrumb' }).getByRole('link').first().click()
    await expect(switcher.getByRole('tab', { name: 'Beta Board' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
  })
})
