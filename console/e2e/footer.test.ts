import { expect, login, test } from './fixtures'

test.describe('the footer', () => {
  test('chooses the color mode from a menu', async ({ engine, page }) => {
    await login(page, await engine.createUser('viewer'))
    await page.goto('/')
    const footer = page.locator('footer')

    await footer.getByRole('button', { name: 'Color Mode' }).click()
    await page.getByRole('menuitemcheckbox', { name: 'Light' }).click()
    await expect(page.locator('html')).toHaveClass(/\blight\b/)

    await footer.getByRole('button', { name: 'Color Mode' }).click()
    await expect(page.getByRole('menuitemcheckbox', { name: 'Light' })).toBeChecked()
    await page.getByRole('menuitemcheckbox', { name: 'Dark' }).click()
    await expect(page.locator('html')).toHaveClass(/\bdark\b/)
  })
})
