import { dialog, expect, expectPage, login, notice, test } from './fixtures'

test.describe('user invites', () => {
  test.beforeEach(async ({ admin, page }) => {
    await login(page, admin)
  })

  test('an invited user sets their password through the link', async ({
    browser,
    engine,
    page,
  }) => {
    await page.goto('/users')
    await page.getByRole('button', { name: 'Invite User' }).click()
    await dialog(page).getByPlaceholder('Username').fill('guest-invited')
    await dialog(page).getByPlaceholder('Email').fill('guest-invited@example.com')
    await dialog(page).getByRole('button', { name: 'Invite' }).click()

    const link = await dialog(page).getByLabel('Invite Link').inputValue()
    expect(link).toContain('/login?invite=')
    await page.keyboard.press('Escape')
    await expect(page.getByText('Invited', { exact: true })).toBeVisible()

    const guest = await browser.newPage()
    await guest.goto(link)
    await expect(guest.getByRole('heading', { name: 'Create Account' })).toBeVisible()
    await expect(guest.getByPlaceholder('Username')).toHaveValue('guest-invited')
    await guest.getByPlaceholder('Password', { exact: true }).fill('chosen-password')
    await guest.getByPlaceholder('Confirm Password').fill('chosen-password')
    await guest.getByRole('button', { name: 'Create Account' }).click()

    await expect(notice(guest, 'Logged in as "guest-invited".')).toBeVisible()
    await expectPage(guest, '/')
    await guest.close()

    const used = await browser.newPage()
    await used.goto(link)
    await expect(used.getByText('This invite link is used or expired.')).toBeVisible()
    await used.close()
    expect((await engine.user('guest-invited'))?.admin).toBe(false)
  })

  test('a new link from the CLI replaces the old one', async ({ browser, engine }) => {
    const first = (
      await engine.ceres('users', 'invite', 'cli-guest', '--email', 'c@example.com')
    ).trim()
    const second = (await engine.ceres('users', 'invite', 'cli-guest')).trim()
    expect(second).not.toEqual(first)

    const guest = await browser.newPage()
    await guest.goto(first)
    await expect(guest.getByText('This invite link is used or expired.')).toBeVisible()
    await guest.goto(second)
    await expect(guest.getByPlaceholder('Username')).toHaveValue('cli-guest')
    await guest.close()
  })
})
