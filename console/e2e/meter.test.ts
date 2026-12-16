import type { Page } from '@playwright/test'

import type { Engine } from './engine'
import { expect, login, test } from './fixtures'

let opened = 0

/** Opens a workspace on `@device` with a "Record" button and a meter set up with `meter` on the
readings it stores, in a row much shorter than it is wide, and records one. Returns the meter's
drawn font size and the height of the frame around it. */
async function recorded(
  page: Page,
  engine: Engine,
  meter: Record<string, unknown>,
): Promise<{ size: number; frame: number }> {
  // Each test opens its own workspace, since tests share an engine.
  const name = `Meters ${String(++opened)}`
  const workspace = {
    layout: [
      {
        height: 'auto',
        widgets: [
          {
            type: 'button',
            name: 'Record',
            address: '@device',
            action: 'record',
            locked: true,
            confirm: false,
          },
        ],
      },
      {
        height: 80,
        widgets: [
          {
            type: 'meter',
            name: 'Pressure',
            particleAddress: '@device',
            particleType: 'reading',
            particleField: 'value',
            ...meter,
          },
        ],
      },
    ],
    meta: {},
  }
  await engine.ceres(
    'workspaces',
    'create',
    '--name',
    name,
    '--scope',
    '@device',
    '--data',
    JSON.stringify(workspace),
  )
  await login(page, await engine.createUser('viewer', { admin: true }))
  await page.goto('/components/@device')
  await page.getByRole('tab', { name }).click()
  await page.getByRole('button', { name: 'Record' }).click()

  // A stored particle publishes no live event the way a sieved one does, so the meter reads it
  // once it is written.
  const value = page.locator('[data-meter-value]')
  await expect(async () => {
    await page.reload()
    await expect(value).toHaveText(/1,008/, { timeout: 1000 })
  }).toPass()

  // The glyphs overflow a fixed line box without moving its edges, so the drawn size is what
  // shows whether the value fits.
  const frame = await value.locator('xpath=ancestor::*[@data-widget-frame][1]').boundingBox()
  if (frame == null) {
    throw new Error('The meter frame is not visible.')
  }

  const size = () => value.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))
  // The resize observer fits the text after the reading first appears.
  if (meter.fitText) {
    await expect.poll(size).toBeLessThanOrEqual(frame.height)
  }

  return { size: await size(), frame: frame.height }
}

test.describe('a meter', () => {
  test('draws its value at 24 px, whatever its box', async ({ engine, page }) => {
    const { size } = await recorded(page, engine, {})
    expect(size).toBe(24)
  })

  test('fitting the meter shrinks a large value into a short box', async ({ engine, page }) => {
    const { size, frame } = await recorded(page, engine, { fitText: true, fontSize: 60 })
    expect(size).toBeLessThanOrEqual(frame)
    expect(size).toBeLessThan(60)
  })
})
