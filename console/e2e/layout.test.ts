import type { Locator, Page } from '@playwright/test'

import type { Engine } from './engine'
import { expect, login, test } from './fixtures'

/** Logs in as a new administrator and returns the "Procedures" workspace's row, which the engine
stores sized to its contents. A new account each time, since the console saves a user's edits as
that user's draft and a drag would carry into the next test. */
async function proceduresRow(page: Page, engine: Engine): Promise<Locator> {
  await login(page, await engine.createUser('editor', { admin: true }))
  await page.goto('/components/@device')
  const execute = page.getByRole('button', { name: 'Execute' })
  await expect(execute).toBeVisible()
  return page.locator('[data-row]').filter({ has: execute }).last()
}

async function heightOf(locator: Locator): Promise<number> {
  const box = await locator.boundingBox()
  expect(box).not.toBeNull()
  return box!.height
}

/** The grip on the bottom edge of `row`. */
function rowEdge(row: Locator): Locator {
  return row.getByRole('separator', { name: 'Row Height' })
}

/** Drags the bottom edge of `row` down by `distance` pixels. */
async function dragRowEdge(page: Page, row: Locator, distance: number): Promise<void> {
  // The mouse moves in viewport coordinates and the grip sits low on the page.
  await rowEdge(row).scrollIntoViewIfNeeded()
  const box = await rowEdge(row).boundingBox()
  expect(box).not.toBeNull()

  const x = box!.x + box!.width / 2
  const y = box!.y + box!.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y + distance, { steps: 5 })
  await page.mouse.up()
}

test.describe('workspace rows', () => {
  test('a row sized to its contents shows all of its widget', async ({ engine, page }) => {
    const row = await proceduresRow(page, engine)

    const rowBox = await row.boundingBox()
    const executeBox = await page.getByRole('button', { name: 'Execute' }).boundingBox()
    expect(rowBox).not.toBeNull()
    expect(executeBox).not.toBeNull()
    expect(executeBox!.y + executeBox!.height).toBeLessThanOrEqual(rowBox!.y + rowBox!.height)
  })

  test('dragging a row fixes its height, and fitting it returns it to its contents', async ({
    engine,
    page,
  }) => {
    const row = await proceduresRow(page, engine)
    const fitted = await heightOf(row)

    await dragRowEdge(page, row, 100)
    await expect.poll(() => heightOf(row)).toBeGreaterThan(fitted + 90)

    await row.click({ button: 'right', position: { x: 20, y: 20 } })
    await page.getByRole('menuitem', { name: 'Fit Row To Content' }).click()
    await expect.poll(() => heightOf(row)).toBeCloseTo(fitted, 0)
  })

  test('double-clicking a row edge returns it to its contents', async ({ engine, page }) => {
    const row = await proceduresRow(page, engine)
    const fitted = await heightOf(row)

    await dragRowEdge(page, row, 100)
    await expect.poll(() => heightOf(row)).toBeGreaterThan(fitted + 90)

    await rowEdge(row).dblclick()
    await expect.poll(() => heightOf(row)).toBeCloseTo(fitted, 0)
  })

  test('a row edge follows the pointer, then snaps when the pointer rests', async ({
    engine,
    page,
    zoom,
  }) => {
    const row = await proceduresRow(page, engine)
    await rowEdge(row).scrollIntoViewIfNeeded()
    // Heights in the console's own pixels, where the snap steps are, while the pointer moves in
    // the viewport's.
    const height = async () => (await heightOf(row)) / zoom
    const fitted = await height()
    const box = (await rowEdge(row).boundingBox())!

    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()

    // The resting pointer snaps the row to a whole step of 5 px, eased in over the settle time.
    // Each target rests 1 or 2 px past a step, away from the rounding boundary between two steps,
    // so the fitted height and the zoom cannot tip it into the neighbor.
    const step = Math.ceil((fitted + 40) / 5) * 5
    const reach = (target: number) => y + (target - fitted) * zoom
    await page.mouse.move(x, reach(step + 1), { steps: 5 })
    await expect.poll(height).toBeCloseTo(step, 0)
    await page.mouse.move(x, reach(step + 7))
    await expect(async () => {
      expect(await height()).toBeCloseTo(step + 7, 0)
    }).toPass({ timeout: 100, intervals: [0] })
    await page.mouse.up()
    await expect.poll(height).toBeCloseTo(step + 5, 0)
  })

  test("a widget's bottom edge sizes its row from just inside the widget", async ({
    engine,
    page,
  }) => {
    const row = await proceduresRow(page, engine)
    await row.scrollIntoViewIfNeeded()
    const fitted = await heightOf(row)
    const card = (await row.locator('[data-widget-frame]').first().boundingBox())!

    const x = card.x + card.width / 2
    const y = card.y + card.height - 3
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x, y + 60, { steps: 5 })
    await page.mouse.up()

    await expect.poll(() => heightOf(row)).toBeGreaterThan(fitted + 50)
  })

  test("a widget's leading edge sizes it against the widget before it", async ({
    engine,
    page,
  }) => {
    await proceduresRow(page, engine)
    const pong = page.getByRole('button', { name: 'Pong', exact: true })
    await pong.scrollIntoViewIfNeeded()
    const row = page.locator('[data-row]').filter({ has: pong })
    const cells = row.locator('[data-widget]')
    const before = await cells.last().boundingBox()

    // The first width grip is Ping's trailing edge, the second Pong's leading one.
    const edge = (await row.getByRole('separator', { name: 'Widget Width' }).nth(1).boundingBox())!
    const x = edge.x + edge.width / 2
    const y = edge.y + edge.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x - 120, y, { steps: 5 })
    await page.mouse.up()

    await expect
      .poll(async () => (await cells.last().boundingBox())!.width)
      .toBeGreaterThan(before!.width + 100)
  })
})
