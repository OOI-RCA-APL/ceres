import { defineStore } from 'pinia'
import * as z from 'zod'

import { useClient } from '@/api/client'
import { type EntityFilter, UUIDEntityModel } from '@/api/entity'
import { DateTimeModel } from '@/api/shared'

export type User = z.infer<typeof UserModel>
export const UserModel = UUIDEntityModel.extend({
  username: z.string(),
  email: z.string(),
  admin: z.boolean(),
  disabled: z.boolean(),
})

export type UserCreate = Omit<User, 'id'> & { password: string }

export type UserInviteCreate = Pick<User, 'username' | 'email' | 'admin'>

export type UserInvite = z.infer<typeof UserInviteModel>
/** An invite not yet accepted, its token held back. */
export const UserInviteModel = z.object({
  user_id: z.string(),
  expires: DateTimeModel,
  created: DateTimeModel,
  inviter_id: z.string().nullable(),
})

export type IssuedUserInvite = z.infer<typeof IssuedUserInviteModel>
/** A new invite's token, answered once when it is issued. */
export const IssuedUserInviteModel = z.object({
  user: UserModel,
  token: z.string(),
  expires: DateTimeModel,
  /** Whether the link went out by mail. */
  mailed: z.boolean(),
})

export type IssuedUserPasswordReset = z.infer<typeof IssuedUserPasswordResetModel>
/** A new password reset's token, answered once when it is issued. */
export const IssuedUserPasswordResetModel = IssuedUserInviteModel

/** The console link that accepts an invite or a password reset. */
export function accountLink(kind: 'invite' | 'reset', token: string): string {
  return `${location.origin}/login?${kind}=${encodeURIComponent(token)}`
}

export type UserOrder = 'username' | 'username:desc' | 'email' | 'email:desc'

export type UserFilter = EntityFilter &
  Partial<{
    username: string | string[] | null
    email: string | string[] | null
    admin: boolean | null
    disabled: boolean | null
    order: UserOrder | null
  }>

export const useUsers = defineStore('users', () => {
  const client = useClient()

  async function get(id: string): Promise<User | null> {
    try {
      return await client.get(`/api/users/${id}`, {
        parse: UserModel,
      })
    } catch {
      return null
    }
  }

  async function getAll(filter?: UserFilter | null, search = ''): Promise<User[]> {
    const text = search.trim()
    const where =
      text === ''
        ? undefined
        : JSON.stringify({
            or: [{ username: { icontains: text } }, { email: { icontains: text } }],
          })
    return await client.get('/api/users', {
      query: { ...filter, where },
      parse: z.array(UserModel),
    })
  }

  async function create(data: UserCreate): Promise<User> {
    return await client.post('/api/users', {
      data,
      parse: UserModel,
    })
  }

  async function update(id: string, data: Partial<User & { password: string }>): Promise<User> {
    return client.patch(`/api/users/${id}`, {
      data,
      parse: UserModel,
    })
  }

  async function del(id: string): Promise<User> {
    return await client.delete(`/api/users/${id}`, {
      parse: UserModel,
    })
  }

  /** Create a user without a password and issue the invite that lets them set one. */
  async function invite(data: UserInviteCreate): Promise<IssuedUserInvite> {
    return await client.post('/api/users/invite', {
      data,
      parse: IssuedUserInviteModel,
    })
  }

  /** Replace a user's invite with a new one, the old link no longer working. */
  async function inviteAgain(id: string): Promise<IssuedUserInvite> {
    return await client.post(`/api/users/${id}/invite`, {
      parse: IssuedUserInviteModel,
    })
  }

  /** Issue a password reset for a user, mailed when the engine sends mail. */
  async function resetPassword(id: string): Promise<IssuedUserPasswordReset> {
    return await client.post(`/api/users/${id}/reset`, {
      parse: IssuedUserPasswordResetModel,
    })
  }

  async function getInvites(): Promise<UserInvite[]> {
    return await client.get('/api/user-invites', {
      parse: z.array(UserInviteModel),
    })
  }

  return {
    get,
    getAll,
    getInvites,
    create,
    delete: del,
    invite,
    inviteAgain,
    resetPassword,
    update,
  }
})
