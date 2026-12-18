import type { Page } from '@playwright/test'

import { adminMenu, dialog, expect, login, test } from './fixtures'

async function openReload(page: Page) {
  await adminMenu(page).click()
  await page.getByRole('menuitem', { name: 'Reload Configuration' }).click()
}

function changes(page: Page) {
  return dialog(page).getByTestId('reload-changes')
}

test.describe('configuration reload', () => {
  test.afterEach(async ({ engine }) => {
    await engine.retitle()
    await engine.ceres('reload')
  })

  test('shows a configured label beside the page actions', async ({ admin, engine, page }) => {
    await engine.retitle(undefined, 'staging')
    await engine.ceres('reload')
    await login(page, admin)

    await expect(page.locator('header [data-console-label]')).toHaveText('staging')
  })

  test('previews the changes without applying them', async ({ admin, engine, page }) => {
    await login(page, admin)
    await engine.retitle('Previewed')

    await openReload(page)

    await expect(dialog(page)).toContainText('A reload would make these changes.')
    await expect(changes(page)).toContainText('Assign Settings')
    await expect(changes(page)).toContainText('console.title')
    await dialog(page).getByRole('button', { name: 'Cancel' }).click()
    await openReload(page)
    await expect(changes(page)).toContainText('console.title')
  })

  test('reports what an applied reload did', async ({ admin, engine, page }) => {
    await login(page, admin)
    await engine.retitle('Applied')
    await openReload(page)

    await dialog(page).getByRole('button', { name: 'Reload' }).click()

    await expect(dialog(page)).toContainText('The reload made these changes.')
    // The modal's own close button shares the name, so take the footer's.
    await dialog(page).getByRole('button', { name: 'Close' }).last().click()
    await openReload(page)
    await expect(dialog(page)).toContainText('a reload would change nothing')
    await expect(dialog(page).getByRole('button', { name: 'Reload' })).toBeDisabled()
  })

  test('previews again when the file changes after the preview', async ({
    admin,
    engine,
    page,
  }) => {
    await login(page, admin)
    await engine.retitle('First')
    await openReload(page)
    await expect(changes(page)).toContainText('console.title')

    await engine.retitle('Second')
    await dialog(page).getByRole('button', { name: 'Reload' }).click()

    await expect(dialog(page)).toContainText('changed since the preview')
    await expect(dialog(page)).toContainText('A reload would make these changes.')
  })
})
