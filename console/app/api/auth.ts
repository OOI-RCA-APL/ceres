import { defineStore } from 'pinia'
import { computed, watch } from 'vue'
import * as z from 'zod'

import { useClient } from '@/api/client'
import { DateTimeModel } from '@/api/shared'
import { type User, UserModel, useUsers } from '@/api/users'
import { type Datetime, duration, utc } from '@/time'

// setTimeout folds its delay into a signed 32 bit integer, so anything past ~24.8 days overflows
// and fires immediately. A 30 day token scheduled naively therefore refreshes in a tight loop.
// Waking daily is far inside that limit, and an early refresh just schedules the next one.
const maxRefreshDelayMs = duration(1, 'day').asMilliseconds()

/** Milliseconds to wait before refreshing an identity that expires at `expires`.

Aimed a minute before the expiry, never negative, and capped a day out so the delay stays inside
what `setTimeout` can count to.
*/
export function refreshDelayMs(expires: string, now: Datetime = utc()): number {
  const delay = duration(utc(expires).subtract(1, 'minute').diff(now)).asMilliseconds()
  return Math.min(Math.max(delay, 0), maxRefreshDelayMs)
}

export type Identity = z.infer<typeof IdentityModel>
export const IdentityModel = z.object({
  user: UserModel,
  expires: DateTimeModel,
  token: z.string(),
  impersonated_by: z.string().nullish(),
})

export type Authority = z.infer<typeof AuthorityModel>
/** The certificate authority signing a managed HTTPS certificate, downloadable at `/ca.crt`. */
export const AuthorityModel = z.object({
  /** SHA-256 fingerprint of its certificate, colon-separated uppercase hex. */
  fingerprint: z.string(),
})

export type AuthSetup = z.infer<typeof AuthSetupModel>
/** First-administrator setup while no user exists. */
export const AuthSetupModel = z.object({
  /** Whether this browser must present the setup code, being on another machine. */
  code: z.boolean(),
  /** The engine's account name, suggested to a browser on the engine's own machine. */
  username: z.string().nullish(),
})

export const AuthFeaturesModel = z.object({
  impersonate: z.boolean(),
  authority: AuthorityModel.nullish(),
  setup: AuthSetupModel.nullish(),
  /** Whether users can ask for a password reset by mail. */
  reset: z.boolean(),
})

export type InvitedUser = z.infer<typeof InvitedUserModel>
/** The account an invite signs in as, shown before its password is chosen. */
export const InvitedUserModel = z.object({
  username: z.string(),
  email: z.string(),
})

export type ResetUser = z.infer<typeof ResetUserModel>
/** The account a password reset sets the password of, shown before the password is chosen. */
export const ResetUserModel = z.object({
  username: z.string(),
})

function getAuthorizationCookieType() {
  if (location.protocol.startsWith('https')) {
    return 'secure'
  }

  return 'insecure'
}

export type AuthStore = ReturnType<typeof useAuth>

export const useAuth = defineStore('auth', () => {
  const client = useClient()
  let identity = $ref<Identity | null>(null)
  let features = $ref<z.infer<typeof AuthFeaturesModel> | null>(null)
  const users = useUsers()

  async function login(username: string, password: string): Promise<Identity> {
    identity = await client.post('/api/auth/login', {
      data: { username, password, cookie: getAuthorizationCookieType() },
      parse: IdentityModel,
    })

    return identity
  }

  type FirstAccount = {
    username: string
    email: string
    password: string
    admin: boolean
    code: string | null
  }

  /** Create the first account while no user exists, signing in as it. */
  async function createFirstAccount({ code, ...account }: FirstAccount): Promise<Identity> {
    identity = await client.post('/api/auth/setup', {
      data: { ...account, code, cookie: getAuthorizationCookieType() },
      parse: IdentityModel,
    })

    return identity
  }

  /** Name the user an invite token belongs to, `null` when the token is not usable. */
  async function checkInvite(token: string): Promise<InvitedUser | null> {
    try {
      return await client.post('/api/auth/invite/check', {
        data: { token },
        parse: InvitedUserModel,
      })
    } catch {
      return null
    }
  }

  /** Accept an invite by choosing a password, signing in as the invited user. */
  async function acceptInvite(token: string, password: string): Promise<Identity> {
    identity = await client.post('/api/auth/invite', {
      data: { token, password, cookie: getAuthorizationCookieType() },
      parse: IdentityModel,
    })

    return identity
  }

  /** Ask for a password reset by mail. The answer is the same whether or not `login` names
   * anyone. */
  async function requestReset(login: string): Promise<void> {
    await client.post('/api/auth/reset/request', { data: { login } })
  }

  /** Name the user a password reset token belongs to, `null` when the token is not usable. */
  async function checkReset(token: string): Promise<ResetUser | null> {
    try {
      return await client.post('/api/auth/reset/check', {
        data: { token },
        parse: ResetUserModel,
      })
    } catch {
      return null
    }
  }

  /** Set a new password with a password reset token, signing in as its user. */
  async function acceptReset(token: string, password: string): Promise<Identity> {
    identity = await client.post('/api/auth/reset', {
      data: { token, password, cookie: getAuthorizationCookieType() },
      parse: IdentityModel,
    })

    return identity
  }

  async function refresh(): Promise<Identity | null> {
    try {
      identity = await client.post('/api/auth/refresh', {
        data: { cookie: getAuthorizationCookieType() },
        parse: IdentityModel,
      })
      return identity
    } catch {
      identity = null
      return null
    }
  }

  async function logout(): Promise<Identity> {
    const result = await client.post('/api/auth/logout', {
      parse: IdentityModel,
    })

    identity = null
    return result
  }

  // The token the admin held before impersonating. Stopping replays it so they land back on their
  // own account without a password, and without any route accepting a call from a user who is not
  // an admin.
  //
  // Held in session storage rather than in memory, because the impersonated identity is not an
  // admin and so cannot start over. Losing this on a page reload would strand the admin as
  // somebody else with nothing but a fresh login to get out. Session storage is per tab and goes
  // away with it, and the equivalent token is already sitting in a cookie either way.
  const impersonationKey = 'ceres.impersonation.previous-token'
  let tokenBeforeImpersonating = $ref<string | null>(sessionStorage.getItem(impersonationKey))

  watch(
    () => tokenBeforeImpersonating,
    (token) => {
      if (token == null) {
        sessionStorage.removeItem(impersonationKey)
      } else {
        sessionStorage.setItem(impersonationKey, token)
      }
    },
  )

  async function loadFeatures() {
    features = await client.get('/api/auth/features', { parse: AuthFeaturesModel })
  }

  async function impersonate(userId: string): Promise<Identity> {
    const previous = tokenBeforeImpersonating ?? identity?.token ?? null
    identity = await client.post('/api/auth/impersonate', {
      data: { user_id: userId, cookie: getAuthorizationCookieType() },
      parse: IdentityModel,
    })

    tokenBeforeImpersonating = previous
    return identity
  }

  /** Return to the account that started impersonating, or sign out if that is no longer possible.
   *
   * The impersonated identity is not an administrator and cannot start over, so losing the stashed
   * token would otherwise be a dead end. Signing out is the honest fallback, since the way back to
   * an administrator is then a password.
   */
  async function stopImpersonating(): Promise<Identity | null> {
    const token = tokenBeforeImpersonating
    tokenBeforeImpersonating = null

    if (token == null) {
      await logout()
      return null
    }

    identity = await client.post('/api/auth/refresh', {
      data: { cookie: getAuthorizationCookieType() },
      init: {
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      },
      parse: IdentityModel,
    })

    return identity
  }

  // Changing a password ends every other session of the account, so this one carries on with the
  // fresh identity the change answers.
  async function changePassword(oldPassword: string, newPassword: string): Promise<User | null> {
    try {
      identity = await client.post('/api/auth/change-password', {
        data: {
          old_password: oldPassword,
          new_password: newPassword,
          cookie: getAuthorizationCookieType(),
        },
        parse: IdentityModel,
      })
      return identity.user
    } catch (error) {
      console.error(error)
      return null
    }
  }

  async function assignPassword(userId: string, password: string): Promise<User | null> {
    try {
      return await users.update(userId, { password })
    } catch (error) {
      console.error(error)
      return null
    }
  }

  return {
    login,
    createFirstAccount,
    checkInvite,
    acceptInvite,
    requestReset,
    checkReset,
    acceptReset,
    refresh,
    logout,
    loadFeatures,
    impersonate,
    stopImpersonating,
    changePassword,
    assignPassword,
    identity: computed(() => identity),
    user: computed(() => identity?.user ?? null),
    isAdmin: computed(() => identity?.user?.admin ?? false),
    isViewer: computed(() => identity?.user),
    canImpersonate: computed(() => features?.impersonate === true),
    /** The authority clients trust for a managed certificate, `null` without one. */
    authority: computed(() => features?.authority ?? null),
    /** First-administrator setup, `null` once a user exists or before the features load. */
    setup: computed(() => features?.setup ?? null),
    /** Whether users can ask for a password reset by mail. */
    canResetPassword: computed(() => features?.reset === true),
    // Either signal is enough, because either one alone goes missing. A refreshed token comes back
    // without `impersonated_by`, and a stash can be lost with the tab. Whichever survives has to
    // still offer the way out, and stopping without a stash signs out rather than stranding anyone.
    isImpersonating: computed(
      () => identity?.impersonated_by != null || tokenBeforeImpersonating != null,
    ),
  }
})
