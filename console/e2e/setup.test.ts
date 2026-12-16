import { readFile } from 'node:fs/promises'

import { Engine } from './engine'
import { test as base, expect, expectPage, notice } from './fixtures'

/** Engines with no user listen past the shared engines' ports, one per worker. */
const basePort = 18600

const test = base.extend<{ fresh: Engine }>({
  // Playwright reads a fixture's dependencies from its first parameter's destructuring.
  // eslint-disable-next-line no-empty-pattern
  fresh: async ({}, use, testInfo) => {
    const engine = await Engine.start(basePort + testInfo.parallelIndex, { setup: true })
    await use(engine)
    await engine.stop()
  },
})

const created = (username: string) => `Created account "${username}".`

test.describe('first account', () => {
  test('is created on the engine machine without a setup code', async ({ fresh, page }) => {
    await expect.poll(() => readFile(fresh.logPath, 'utf8')).toContain('No user exists yet.')
    await page.goto(`${fresh.url}/login`)

    await expect(page.getByRole('heading', { name: 'Create Account' })).toBeVisible()
    await expect(page.getByLabel('Setup Code')).toHaveCount(0)
    await page.getByPlaceholder('Username').fill('first')
    await page.getByPlaceholder('Email').fill('first@example.com')
    await page.getByPlaceholder('Password').fill('abcdefgh')
    await page.getByRole('button', { name: 'Create Account' }).click()

    await expect(notice(page, created('first'))).toBeVisible()
    await expectPage(page, '/')
    expect((await fresh.user('first'))?.admin).toBe(true)

    await page.goto(`${fresh.url}/login`)
    await expect(page.getByRole('heading', { name: 'Login' })).toBeVisible()
  })

  test('is created from another machine through the printed link', async ({ fresh, page }) => {
    await page.setExtraHTTPHeaders({ 'X-Forwarded-For': '203.0.113.7' })
    const link = new URL((await fresh.ceres('console', 'url')).trim())
    const code = link.searchParams.get('setup') ?? ''
    expect(code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/)

    await page.goto(`${fresh.url}/login${link.search}`)

    await expect(page.getByRole('heading', { name: 'Create Account' })).toBeVisible()
    const boxes = page.getByLabel('Setup Code').getByRole('textbox')
    await expect(boxes).toHaveCount(8)
    await expect(boxes.first()).toHaveValue(code.charAt(0))
    await expect(boxes.last()).toHaveValue(code.charAt(8))
    await page.getByPlaceholder('Username').fill('remote')
    await page.getByPlaceholder('Email').fill('remote@example.com')
    await page.getByPlaceholder('Password').fill('abcdefgh')
    await page.getByRole('switch', { name: 'Administrator' }).click()
    await page.getByRole('button', { name: 'Create Account' }).click()

    await expect(notice(page, created('remote'))).toBeVisible()
    await expectPage(page, '/')
    expect((await fresh.user('remote'))?.admin).toBe(false)
  })
})
