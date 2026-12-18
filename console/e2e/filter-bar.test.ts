import { expect, login, test } from './fixtures'

test.describe('the filter bar', () => {
  test('narrows a particle view by a declared data field and its type', async ({
    admin,
    engine,
    page,
  }) => {
    const name = 'Filtered Readings'
    const workspace = {
      layout: [{ height: 300, widgets: [{ type: 'particles', name: 'Readings', query: [] }] }],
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
    await login(page, admin)
    await page.goto('/components/@device')
    await page.getByRole('tab', { name }).click()

    const bar = page.getByRole('textbox', { name: 'Filter' })
    await bar.fill('val')
    await page.getByRole('button', { name: /Reading › Value/ }).dispatchEvent('mousedown')

    // Picking a data field narrows to its type as a chip of its own.
    await expect(page.locator('[data-filter-chip]').first()).toContainText('Type')
    await page.keyboard.type('5')
    await page.keyboard.press('Enter')

    const filtered = page.waitForRequest((request) => {
      const where = new URL(request.url()).searchParams.get('where')
      return request.url().includes('/api/particles') && where?.includes('"ge":5') === true
    })
    await page.getByRole('button', { name: 'Comparison: =' }).last().click()
    await page.getByRole('menuitem', { name: '≥' }).click()

    const where = new URL((await filtered).url()).searchParams.get('where')
    expect(JSON.parse(where!)).toEqual({
      and: [{ type: { eq: 'reading' } }, { 'data.value': { ge: 5 } }],
    })
  })

  test('shows a declared data field as a column of its own', async ({ engine, page }) => {
    const name = 'Reading Columns'
    const record = { type: 'button', name: 'Record', address: '@device', action: 'record' }
    const workspace = {
      layout: [
        { height: 'auto', widgets: [{ ...record, locked: true, confirm: false }] },
        { height: 300, widgets: [{ type: 'particles', name: 'Readings', query: [] }] },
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
    // A new account, whose only draft is the column chosen below.
    const user = await engine.createUser('editor', { admin: true })
    await login(page, user)
    await page.goto('/components/@device')
    await page.getByRole('tab', { name }).click()
    await page.getByRole('button', { name: 'Record' }).click()

    await page.getByRole('button', { name: 'Data Columns' }).click()
    await page.getByRole('menuitemcheckbox', { name: 'Value' }).click()
    await page.keyboard.press('Escape')

    await expect(page.getByRole('button', { name: 'Value', exact: true })).toBeVisible()
    // The column lives in the draft, which saves after a pause, so a reload before then loses it.
    await expect.poll(() => engine.edits(user)).toBe(1)
    // A stored particle publishes no live event the way a sieved one does, so the view reads it
    // once it is written.
    await expect(async () => {
      await page.reload()
      await expect(page.getByRole('cell', { name: '1008.25', exact: true })).toBeVisible({
        timeout: 1000,
      })
    }).toPass()
  })

  test('filters to or excludes the value of a cell right-clicked', async ({
    admin,
    engine,
    page,
  }) => {
    const name = 'Reading Cells'
    const record = { type: 'button', name: 'Record', address: '@device', action: 'record' }
    const workspace = {
      layout: [
        { height: 'auto', widgets: [{ ...record, locked: true, confirm: false }] },
        { height: 300, widgets: [{ type: 'particles', name: 'Readings', query: [] }] },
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
    await login(page, admin)
    await page.goto('/components/@device')
    await page.getByRole('tab', { name }).click()
    await page.getByRole('button', { name: 'Record' }).click()

    const cell = page.getByRole('cell', { name: 'reading', exact: true }).first()
    await expect(async () => {
      await page.reload()
      await expect(cell).toBeVisible({ timeout: 1000 })
    }).toPass()

    /** Picks `action` on the type cell and returns the `where` the view then reads with. */
    async function pick(action: string): Promise<unknown> {
      const request = page.waitForRequest(
        (sent) => sent.url().includes('/api/particles?') && sent.url().includes('where'),
      )
      await cell.click({ button: 'right' })
      await page.getByRole('menuitem', { name: action }).click()
      return JSON.parse(new URL((await request).url()).searchParams.get('where')!)
    }

    expect(await pick('Filter To This Value')).toEqual({ type: { eq: 'reading' } })
    expect(await pick('Exclude This Value')).toEqual({
      and: [{ type: { eq: 'reading' } }, { type: { ne: 'reading' } }],
    })
  })

  test('completes a condition typed out with its operator and value', async ({
    admin,
    engine,
    page,
  }) => {
    const name = 'Typed Readings'
    const workspace = {
      layout: [{ height: 300, widgets: [{ type: 'particles', name: 'Readings', query: [] }] }],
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
    await login(page, admin)
    await page.goto('/components/@device')
    await page.getByRole('tab', { name }).click()

    const bar = page.getByRole('textbox', { name: 'Filter' })
    const filtered = page.waitForRequest((request) => {
      const where = new URL(request.url()).searchParams.get('where')
      return request.url().includes('/api/particles') && where?.includes('"gt":5') === true
    })
    // A data field answers to its own name, and the operator to any way of writing it.
    await bar.fill('value greater_than 5')
    await bar.press('Enter')

    const where = new URL((await filtered).url()).searchParams.get('where')
    expect(JSON.parse(where!)).toEqual({
      and: [{ type: { eq: 'reading' } }, { 'data.value': { gt: 5 } }],
    })
  })
})
