import type { Locator, Page } from '@playwright/test'

import type { Engine } from './engine'
import { expect, login, steadyBox, test } from './fixtures'

/** Logs in as a new administrator and opens `@device`, whose workspace holds a bar of "Echo" and
"Hold" buttons. A new account each time, since the console saves a user's edits as that user's
draft. */
async function openBar(page: Page, engine: Engine): Promise<Locator> {
  await login(page, await engine.createUser('editor', { admin: true }))
  await page.goto('/components/@device')
  const bar = page.locator('[data-widget-id]').filter({ hasText: 'Controls' })
  await expect(bar.getByRole('button', { name: 'Hold' })).toBeVisible()
  // The mouse moves in viewport coordinates and the bar sits below the fold.
  await bar.scrollIntoViewIfNeeded()

  return bar
}

/** The left edge of each named button in `bar`, to read their order from. */
async function leftOf(bar: Locator, name: string): Promise<number> {
  const box = await bar.getByRole('button', { name, exact: true }).boundingBox()
  expect(box).not.toBeNull()
  return box!.x
}

test.describe('buttons', () => {
  test('a button runs its procedure', async ({ engine, page }) => {
    const finished = (await engine.logs('@device', 'hold finished')).length
    const bar = await openBar(page, engine)

    await bar.getByRole('button', { name: 'Hold' }).click()

    await expect
      .poll(async () => (await engine.logs('@device', 'hold finished')).length)
      .toBe(finished + 1)
  })

  test('dragging a button past another reorders them, without pressing it', async ({
    engine,
    page,
  }) => {
    const bar = await openBar(page, engine)
    const echo = await bar.getByRole('button', { name: 'Echo' }).boundingBox()
    const hold = await bar.getByRole('button', { name: 'Hold' }).boundingBox()
    expect(echo).not.toBeNull()
    expect(hold).not.toBeNull()

    await page.mouse.move(echo!.x + echo!.width / 2, echo!.y + echo!.height / 2)
    await page.mouse.down()
    await page.mouse.move(hold!.x + hold!.width - 2, hold!.y + hold!.height / 2, { steps: 10 })
    // A target opens the layout only once it has been held.
    await page.waitForTimeout(400)
    await page.mouse.up()

    await expect
      .poll(async () => (await leftOf(bar, 'Hold')) < (await leftOf(bar, 'Echo')))
      .toBe(true)
    await expect(page.getByRole('dialog')).toBeHidden()
    // The bar stays the height it was stored at.
    expect((await bar.boundingBox())?.height).toBeLessThan(80)
  })

  test('a held Command or Control shows the default cursor on a button', async ({
    engine,
    page,
  }) => {
    const bar = await openBar(page, engine)
    const hold = bar.getByRole('button', { name: 'Hold' })
    const cursor = () => hold.evaluate((element) => getComputedStyle(element).cursor)
    await hold.hover()
    expect(await cursor()).toBe('pointer')

    await page.keyboard.down('ControlOrMeta')
    await expect.poll(cursor).toBe('default')

    await page.keyboard.up('ControlOrMeta')
    await expect.poll(cursor).toBe('pointer')
  })

  test('a dragged button follows the pointer as itself, the others making room', async ({
    engine,
    page,
  }) => {
    const bar = await openBar(page, engine)
    const echo = await bar.getByRole('button', { name: 'Echo' }).boundingBox()
    const hold = await bar.getByRole('button', { name: 'Hold' }).boundingBox()
    expect(echo).not.toBeNull()
    expect(hold).not.toBeNull()
    const holdLeft = hold!.x

    await page.mouse.move(echo!.x + 4, echo!.y + 4)
    await page.mouse.down()
    const end = { x: hold!.x + hold!.width - 2, y: hold!.y + hold!.height / 2 }
    await page.mouse.move(end.x, end.y, { steps: 10 })

    // The copy is held at the point it was picked up by, to within the pointer's whole pixels.
    const lift = page.locator('[data-widget-lift]')
    await expect(lift).toContainText('Echo')
    const lifted = await lift.boundingBox()
    expect(Math.abs(lifted!.x - (end.x - 4))).toBeLessThan(2)
    expect(Math.abs(lifted!.y - (end.y - 4))).toBeLessThan(2)

    // Hold moves into the room Echo left, without waiting, and Echo's room opens after it.
    const room = bar.locator('[data-widget-room]')
    await expect.poll(async () => (await leftOf(bar, 'Hold')) < holdLeft).toBe(true)
    await expect
      .poll(async () => (await room.boundingBox())!.x > (await leftOf(bar, 'Hold')))
      .toBe(true)

    await page.mouse.up()
    await expect(lift).toBeHidden()
    await expect
      .poll(async () => (await leftOf(bar, 'Hold')) < (await leftOf(bar, 'Echo')))
      .toBe(true)
  })

  test('dragging one of two picked-out buttons moves both', async ({ engine, page }) => {
    const bar = await openBar(page, engine)
    await bar.getByRole('button', { name: 'Echo' }).click({ modifiers: ['ControlOrMeta'] })
    await bar.getByRole('button', { name: 'Hold' }).click({ modifiers: ['ControlOrMeta'] })
    const hold = await bar.getByRole('button', { name: 'Hold' }).boundingBox()
    const chart = await page
      .locator('[data-widget-id]')
      .filter({ hasText: 'Readings' })
      .boundingBox()
    expect(hold).not.toBeNull()
    expect(chart).not.toBeNull()

    // Into the gap above the chart's row, which opens a row of its own there.
    await page.mouse.move(hold!.x + hold!.width / 2, hold!.y + hold!.height / 2)
    await page.mouse.down()
    await page.mouse.move(chart!.x + chart!.width / 2, chart!.y - 2, { steps: 10 })
    await page.waitForTimeout(400)
    await page.mouse.up()

    await expect(bar.getByRole('button', { name: 'Echo' })).toBeHidden()
    await expect(bar.getByRole('button', { name: 'Hold' })).toBeHidden()
    await expect(page.getByRole('button', { name: 'Echo', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Hold', exact: true })).toBeVisible()
  })

  test('a section laying out buttons adds another', async ({ engine, page }) => {
    const bar = await openBar(page, engine)
    await bar.hover()

    await bar.getByRole('button', { name: 'Add Widget' }).click()
    const composer = page.getByRole('dialog', { name: /^Add to/ })
    await composer.getByRole('tab', { name: 'Widgets' }).click()
    await composer.getByRole('button', { name: 'Button', exact: true }).click()

    await expect(bar.getByRole('button', { name: 'Button', exact: true })).toBeVisible()
  })

  test('a button dropped onto another groups the two, on the side it was dropped', async ({
    engine,
    page,
  }) => {
    await openBar(page, engine)
    await liftPing(page)
    await overPong(page, 'after')

    await expect(group(page)).toHaveCount(1)
    const room = group(page).locator('[data-widget-room]')
    await expect
      .poll(async () => (await room.boundingBox())!.x > (await leftOf(group(page), 'Pong')))
      .toBe(true)
    await page.mouse.up()

    await expect(group(page)).toHaveCount(1)
    await expect
      .poll(async () => (await leftOf(group(page), 'Pong')) < (await leftOf(group(page), 'Ping')))
      .toBe(true)
  })

  test('a button dropped beside another groups the two, on that side', async ({ engine, page }) => {
    await openBar(page, engine)
    await liftPing(page)
    await besidePong(page, 'before')

    await expect(group(page)).toHaveCount(1)
    const room = group(page).locator('[data-widget-room]')
    await expect
      .poll(async () => (await room.boundingBox())!.x < (await leftOf(group(page), 'Pong')))
      .toBe(true)
    await page.mouse.up()

    await expect
      .poll(async () => (await leftOf(group(page), 'Ping')) < (await leftOf(group(page), 'Pong')))
      .toBe(true)
  })

  test('a button carried over another and on leaves no group', async ({ engine, page }) => {
    await openBar(page, engine)
    await liftPing(page)
    await overPong(page, 'before')
    await expect(group(page)).toHaveCount(1)

    const grouped = await group(page).boundingBox()
    await page.mouse.move(grouped!.x, grouped!.y + grouped!.height + 150, { steps: 10 })
    await expect(group(page)).toHaveCount(0)
    await page.keyboard.press('Escape')

    await expect(group(page)).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Ping', exact: true })).toBeVisible()
  })
})

/** The widget holding "Pong" and "Ping", or the room open for "Ping" while it is carried, which
exists only once they are grouped. */
function group(page: Page): Locator {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  return page
    .locator('[data-widget-id]')
    .filter({ has: button('Pong') })
    .filter({ has: button('Ping').or(page.locator('[data-widget-room]')) })
}

/** Presses "Ping" and carries it far enough to start dragging it. */
async function liftPing(page: Page) {
  const ping = page.getByRole('button', { name: 'Ping', exact: true })
  await ping.scrollIntoViewIfNeeded()
  const box = await ping.boundingBox()
  expect(box).not.toBeNull()

  await page.mouse.move(box!.x + 4, box!.y + 4)
  await page.mouse.down()
  await page.mouse.move(box!.x + 4, box!.y + 24, { steps: 5 })
}

/** "Pong" once it stands still after "Ping" has left its row. */
async function pongBox(page: Page) {
  return steadyBox(
    page.locator('[data-widget-bare]').getByRole('button', { name: 'Pong', exact: true }),
  )
}

/** Moves the pointer onto one half of "Pong". It jumps to the far edge of Pong's own cell on that
side, out of reach of a group, then comes in level with "Pong", so the path crosses no other row,
whose room would open after a moment and shift "Pong" under the pointer, and never the other half
of "Pong". */
async function overPong(page: Page, side: 'before' | 'after') {
  const box = await pongBox(page)
  const cell = await steadyBox(
    page.locator('[data-widget]').filter({
      has: page.getByRole('button', { name: 'Pong', exact: true }),
    }),
  )
  const y = box.y + box.height / 2
  await page.mouse.move(side === 'before' ? cell.x + 8 : cell.x + cell.width - 8, y)
  const x = side === 'before' ? box.x + box.width * 0.25 : box.x + box.width * 0.75
  await page.mouse.move(x, y, { steps: 4 })
}

/** Moves the pointer level with "Pong", clear of it on one side within its cell. */
async function besidePong(page: Page, side: 'before' | 'after') {
  const box = await pongBox(page)
  const x = side === 'before' ? box.x - 40 : box.x + box.width + 40
  await page.mouse.move(x, box.y + box.height / 2, { steps: 10 })
}
