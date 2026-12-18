import { defineStore } from 'pinia'
import * as z from 'zod'

import { useAuth } from '@/api/auth'
import { useClient } from '@/api/client'
import { Failure } from '@/errors'

/** How often a change is reapplied after other writes beat it before giving up. */
const changeAttempts = 5

type HeldVariable = { value: unknown; revision: number }

/** Each user's own variables, such as the open workspaces, kept on the engine so they follow the
user from browser to browser.

Names are namespaced with `/`, such as `console/workspaces/open`. Every write names the revision it
read, and a write another one beat is refused rather than lost, so a change is given as a function
of the current value and reapplied to whatever won.
*/
export const useUserVariables = defineStore('user-variables', () => {
  const auth = useAuth()
  const client = useClient()

  /** The value and revision of each variable as last read or written. */
  const held = new Map<string, HeldVariable>()

  function path(userId: string, name: string) {
    return `/api/users/${userId}/variables/${encodeURIComponent(name)}`
  }

  /** Read `name` from the engine, `null` when the user has none by that name. */
  async function fetchHeld(userId: string, name: string): Promise<HeldVariable | null> {
    try {
      const stored = await client.get(path(userId, name), {
        parse: z.object({ value: z.unknown(), revision: z.number() }),
      })
      held.set(name, stored)
      return stored
    } catch (error) {
      if (error instanceof Failure && error.error.type === 'not-found-error') {
        held.delete(name)
        return null
      }

      throw error
    }
  }

  /** The value of `name`, `null` when the user has none or it no longer matches `model`. */
  async function get<T extends z.ZodType>(name: string, model: T): Promise<z.infer<T> | null> {
    if (auth.user == null) {
      return null
    }

    const stored = await fetchHeld(auth.user.id, name)
    const parsed = model.safeParse(stored?.value)
    return parsed.success ? parsed.data : null
  }

  /** Write `change` of the current value of `name` and return what was written.

  The change runs against the value last read, and again against a fresh read whenever another
  write came first, so it must derive the new value from the one it is given rather than from
  anything captured before.
  */
  async function update<T extends z.ZodType>(
    name: string,
    model: T,
    change: (current: z.infer<T> | null) => z.infer<T>,
  ): Promise<z.infer<T> | null> {
    const user = auth.user
    if (user == null) {
      return null
    }

    let current = held.has(name) ? (held.get(name) ?? null) : await fetchHeld(user.id, name)
    for (let attempt = 0; attempt < changeAttempts; attempt++) {
      const parsed = model.safeParse(current?.value)
      const value = change(parsed.success ? parsed.data : null)
      try {
        const written = await client.put(path(user.id, name), {
          data: { value, revision: current?.revision ?? null },
          parse: z.object({ revision: z.number() }),
        })
        held.set(name, { value, revision: written.revision })
        return value
      } catch (error) {
        if (!(error instanceof Failure && error.error.type === 'user-variable-changed-error')) {
          throw error
        }

        current = await fetchHeld(user.id, name)
      }
    }

    throw new Error(`Gave up writing "${name}" after ${changeAttempts} conflicting writes.`)
  }

  return { get, update }
})
