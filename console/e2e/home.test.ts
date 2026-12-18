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

  test('shows a workspace set as a personal dashboard from its tab, until removed', async ({
    engine,
    page,
  }) => {
    await engine.ceres('workspaces', 'create', '--name', 'Own Board', '--scope', '@')
    // A global dashboard of its own keeps the switcher showing once the personal one goes.
    await engine.ceres('workspaces', 'create', '--name', 'Gamma Board', '--scope', '@')
    await engine.ceres(
      'workspaces',
      'update',
      '--where',
      'name eq "Gamma Board"',
      '--set',
      '{global_dashboard: true}',
      '--no-confirm',
    )
    await login(page, await engine.createUser('owner', { admin: true }))
    await page.goto('/workspaces')
    await page.getByRole('main').getByText('Own Board', { exact: true }).click()
    const tab = page.getByRole('tab', { name: /Own Board/ })
    // Other tests' global dashboards may share the switcher, which a name tells apart.
    const ownDashboard = page
      .getByRole('navigation', { name: 'Dashboards' })
      .getByRole('tab', { name: 'Own Board' })

    await tab.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Set As Personal Dashboard' }).click()
    await page.getByRole('navigation', { name: 'breadcrumb' }).getByRole('link').first().click()
    await expect(ownDashboard).toBeVisible()

    await page.goto('/workspaces')
    await tab.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Remove From Personal Dashboards' }).click()
    await page.getByRole('navigation', { name: 'breadcrumb' }).getByRole('link').first().click()
    await expect(page.getByRole('navigation', { name: 'Dashboards' })).toBeVisible()
    await expect(ownDashboard).toHaveCount(0)
  })
})
