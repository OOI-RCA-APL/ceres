import { defineStore } from 'pinia'
import * as z from 'zod'

import { useClient } from '@/api/client'
import { type EntityFilter, UUIDEntityModel } from '@/api/entity'

export type User = z.infer<typeof UserModel>
export const UserModel = UUIDEntityModel.extend({
  username: z.string(),
  email: z.string(),
  admin: z.boolean(),
  disabled: z.boolean(),
})

export type UserCreate = Omit<User, 'id'> & { password: string }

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

  return {
    get,
    getAll,
    create,
    delete: del,
    update,
  }
})
