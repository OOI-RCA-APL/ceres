import type { Locator, Page } from '@playwright/test'

import { expect, login, test } from './fixtures'

/** The center of the named button. */
async function centerOf(page: Page, name: string): Promise<{ x: number; y: number }> {
  const box = await page.getByRole('button', { name, exact: true }).boundingBox()
  expect(box).not.toBeNull()
  return { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
}

/** Draws a selection box from beside `from` to beside `to`, both button names, reaching `reach`
pixels past each so the box starts on empty space. */
async function drawBox(page: Page, from: string, to: string, reach: number, modifier?: 'Shift') {
  const start = await centerOf(page, from)
  const end = await centerOf(page, to)
  if (modifier != null) {
    await page.keyboard.down(modifier)
  }

  await page.mouse.move(start.x - reach, start.y - 8)
  await page.mouse.down()
  await page.mouse.move(end.x + reach, end.y + 8, { steps: 8 })
  await expect(page.locator('[data-marquee]')).toBeVisible()
  await page.mouse.up()
  if (modifier != null) {
    await page.keyboard.up(modifier)
  }
}

function button(page: Page, name: string): Locator {
  return page.getByRole('button', { name, exact: true })
}

test.describe('the selection box', () => {
  test.beforeEach(async ({ engine, page }) => {
    // A new account each time, since the console saves a user's edits as that user's draft.
    await login(page, await engine.createUser('editor', { admin: true }))
    await page.goto('/components/@device')
    await expect(button(page, 'Pong')).toBeVisible()
    await button(page, 'Pong').scrollIntoViewIfNeeded()
  })

  test('selects the widgets it touches', async ({ page }) => {
    await drawBox(page, 'Ping', 'Pong', 60)
    await page.keyboard.press('Delete')

    await expect(button(page, 'Ping')).toHaveCount(0)
    await expect(button(page, 'Pong')).toHaveCount(0)
    await expect(button(page, 'Echo')).toBeVisible()
  })

  test('drawn inside a section, selects what it holds and not the section', async ({ page }) => {
    await drawBox(page, 'Echo', 'Hold', 30)
    await page.keyboard.press('Delete')

    await expect(button(page, 'Echo')).toHaveCount(0)
    await expect(button(page, 'Hold')).toHaveCount(0)
    await expect(page.locator('[data-widget-id]').filter({ hasText: 'Controls' })).toBeVisible()
  })

  test('enclosing a section selects it with what it holds', async ({ page }) => {
    const section = page.locator('[data-widget-id]').filter({ hasText: 'Controls' }).first()
    const bounds = (await section.boundingBox())!
    await page.mouse.move(bounds.x - 4, bounds.y + bounds.height + 4)
    await page.mouse.down()
    await page.mouse.move(bounds.x + bounds.width + 4, bounds.y - 4, { steps: 8 })
    await page.mouse.up()

    await expect(section).toHaveAttribute('data-widget-selected')
    for (const name of ['Echo', 'Hold']) {
      await expect(
        page.locator('[data-widget-bare]').filter({ has: button(page, name) }),
      ).toHaveAttribute('data-widget-selected')
    }
  })

  test('adds to the selection across layouts while Shift is held', async ({ page }) => {
    await drawBox(page, 'Ping', 'Ping', 40)
    await drawBox(page, 'Echo', 'Echo', 30, 'Shift')
    await page.keyboard.press('Delete')

    await expect(button(page, 'Ping')).toHaveCount(0)
    await expect(button(page, 'Echo')).toHaveCount(0)
    await expect(button(page, 'Pong')).toBeVisible()
    await expect(button(page, 'Hold')).toBeVisible()
  })
})
