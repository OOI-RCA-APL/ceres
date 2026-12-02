import { expect, login, test } from './fixtures'

/** A workspace on `@device` with a "Record" button and a meter on the readings it stores, in a
row much shorter than it is wide. */
const metersWorkspace = {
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
        },
      ],
    },
  ],
  meta: {},
}

test.describe('a meter', () => {
  test('fits its value inside a short box', async ({ engine, page }) => {
    await engine.ceres(
      'workspaces',
      'create',
      '--name',
      'Meters',
      '--scope',
      '@device',
      '--data',
      JSON.stringify(metersWorkspace),
    )
    await login(page, await engine.createUser('viewer', { admin: true }))
    await page.goto('/components/@device')
    await page.getByRole('tab', { name: /Meters/ }).click()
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
    const size = await value.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))
    expect(size).toBeLessThanOrEqual(frame!.height)
  })
})
