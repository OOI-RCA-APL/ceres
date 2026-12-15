import { expect, login, test } from './fixtures'

test.describe('the drawer', () => {
  test('lists the workspaces shown last and pinned, and every one on request', async ({
    engine,
    page,
  }) => {
    await login(page, await engine.createUser('shortcuts', { admin: true }))
    await page.goto('/components/@device')
    const tab = page.getByRole('tab', { name: /Procedures/ })
    await expect(tab).toBeVisible()
    const drawer = page.locator('aside').first()
    const row = drawer.locator('[data-drawer-workspace]').filter({ hasText: 'Procedures' })

    await expect(row).toContainText('@device')
    await tab.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Pin to Drawer' }).click()
    await expect(row.getByLabel('Pinned')).toBeVisible()

    await drawer.getByRole('button', { name: 'All Workspaces' }).click()
    await expect(page.getByRole('dialog', { name: 'All Workspaces' })).toBeVisible()
  })

  test('offers no workspaces while signed out', async ({ page }) => {
    await page.goto('/')
    await expect(page.locator('header')).toBeVisible()

    await expect(page.locator('aside').getByRole('link', { name: 'Workspaces' })).toHaveCount(0)
  })
  test('its "Components" row lines up with the rows above it', async ({ engine, page }) => {
    await login(page, await engine.createUser('viewer', { admin: true }))
    await page.goto('/')
    const drawer = page.locator('aside').first()
    const workspaces = await drawer.getByRole('link', { name: 'Workspaces' }).boundingBox()
    const components = await drawer.getByPlaceholder('Components').locator('xpath=..').boundingBox()
    expect(components?.height).toBe(workspaces?.height)
  })

  test('the status badge on "Components" acts on a lone component', async ({ engine, page }) => {
    await login(page, await engine.createUser('operator', { admin: true }))
    await page.goto('/')
    const header = page.locator('aside').first().getByPlaceholder('Components').locator('xpath=..')
    await header.locator('.cursor-pointer').first().hover()
    await page.getByText(/^(Running|Stopped)$/).hover()
    await expect(page.getByRole('button', { name: /^(Start|Stop) All/ })).toBeVisible()
  })

  test('slides closed and open again', async ({ engine, page }) => {
    await login(page, await engine.createUser('viewer'))
    await page.goto('/')
    const drawer = page.locator('aside').first()
    const frame = drawer.locator('xpath=..')
    const toggle = page.getByRole('button', { name: 'Toggle Drawer' })
    const open = await frame.evaluate((element) => element.getBoundingClientRect().width)

    // Two frames into the slide the drawer is still there, narrower than open.
    const midway = await frame.evaluate(async (element) => {
      document.querySelector<HTMLElement>('[aria-label="Toggle Drawer"]')?.click()
      for (const _ of [0, 1]) {
        await new Promise(requestAnimationFrame)
      }

      return element.getBoundingClientRect().width
    })
    expect(midway).toBeGreaterThan(0)
    expect(midway).toBeLessThan(open)
    await expect(drawer).toHaveCount(0)

    await toggle.click()
    await expect
      .poll(() => frame.evaluate((element) => element.getBoundingClientRect().width))
      .toBe(open)
  })
})
