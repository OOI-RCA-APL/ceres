import { expect, login, test } from './fixtures'

test.describe('the drawer', () => {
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
})
