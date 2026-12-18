import { dialog, expect, expectPage, login, notice, test } from './fixtures'

test.describe('password resets', () => {
  test('a reset link an administrator issues sets a new password once', async ({
    admin,
    browser,
    engine,
    page,
  }) => {
    const user = await engine.createUser('forgetful')
    await login(page, admin)
    await page.goto(`/users/${user.id}`)
    await page.getByRole('button', { name: 'New Reset Link' }).click()

    const link = await dialog(page).getByLabel('Reset Link').inputValue()
    expect(link).toContain('/login?reset=')

    const guest = await browser.newPage()
    await guest.goto(link)
    await expect(guest.getByRole('heading', { name: 'Reset Password' })).toBeVisible()
    await expect(guest.getByPlaceholder('Username')).toHaveValue(user.username)
    await guest.getByPlaceholder('Password', { exact: true }).fill('a-newer-password')
    await guest.getByPlaceholder('Confirm Password').fill('a-newer-password')
    await guest.getByRole('button', { name: 'Set Password' }).click()

    await expect(notice(guest, `Logged in as "${user.username}".`)).toBeVisible()
    await expectPage(guest, '/')
    await guest.goto(link)
    await expect(guest.getByText('This reset link is used or expired.')).toBeVisible()
    await guest.close()
  })

  test('the login page asks for a reset link by mail', async ({ page }) => {
    await page.goto('/login')
    await page.getByRole('button', { name: 'Forgot Password?' }).click()
    await expect(page.getByRole('heading', { name: 'Reset Password' })).toBeVisible()
    await page.getByLabel('Username Or Email').fill('nobody@example.com')
    await page.getByRole('button', { name: 'Send Reset Link' }).click()

    await expect(page.getByText('If an account matches, a reset link is on its way')).toBeVisible()
    await page.getByRole('button', { name: 'Back To Login' }).click()
    await expect(page.getByRole('heading', { name: 'Login' })).toBeVisible()
  })
})
