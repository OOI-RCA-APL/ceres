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
})
