import type { Page, Route } from '@playwright/test'

import type { Engine } from './engine'
import { expect, login, test } from './fixtures'

let opened = 0

/** Opens a workspace holding a meter that counts messages, with every aggregate request held
until the returned `release` lets it through. */
async function heldMeter(page: Page, engine: Engine) {
  const held: Route[] = []
  let isReleased = false
  await page.route('**/api/messages/aggregate**', async (route) => {
    if (isReleased) {
      await route.continue()
    } else {
      held.push(route)
    }
  })

  // Each test opens its own workspace, since tests share an engine.
  const name = `Slow Meter ${String(++opened)}`
  const meter = {
    type: 'meter',
    name: 'Messages',
    source: { kind: 'records', family: 'messages', measure: 'count', filter: {} },
  }
  await engine.ceres(
    'workspaces',
    'create',
    '--name',
    name,
    '--scope',
    '@',
    '--data',
    JSON.stringify({ layout: [{ height: 120, widgets: [meter] }], meta: {} }),
  )
  await login(page, await engine.createUser('viewer', { admin: true }))
  await page.goto('/workspaces')
  await page.getByRole('main').getByText(name, { exact: true }).click()
  await expect.poll(() => held.length).toBeGreaterThan(0)

  async function release() {
    isReleased = true
    for (const route of held.splice(0)) {
      await route.continue()
    }
  }

  return { release }
}

test.describe('a data widget loading slowly', () => {
  test('shows that it is loading until its data arrives', async ({ engine, page }) => {
    const { release } = await heldMeter(page, engine)
    const loading = page.getByRole('status').filter({ hasText: 'Loading' })
    await expect(loading).toBeVisible()

    await release()
    await expect(page.locator('[data-meter-value]')).toHaveText(/\d/)
    await expect(loading).toBeHidden()
  })

  test('abandons its request once nothing shows it', async ({ engine, page }) => {
    await heldMeter(page, engine)
    const abandoned = page.waitForEvent('requestfailed', (request) =>
      request.url().includes('/api/messages/aggregate'),
    )

    await page.locator('aside').getByRole('link', { name: 'Engine' }).click()
    await abandoned
  })
})
