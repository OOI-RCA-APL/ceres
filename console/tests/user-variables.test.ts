import { createPinia, setActivePinia } from 'pinia'
import { describe, expect, it, vi } from 'vitest'
import * as z from 'zod'

import { useUserVariables } from '@/api/user-variables'
import { Failure } from '@/errors'

/** One variable as the engine holds it, written only by a request naming its current revision. */
const engine = vi.hoisted(() => ({ stored: null as { value: unknown; revision: number } | null }))

vi.mock('@/api/auth', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }))
vi.mock('@/api/client', () => ({
  useClient: () => ({
    get: async () => {
      if (engine.stored == null) {
        throw new Failure({ __error__: true, type: 'not-found-error' })
      }

      return { ...engine.stored }
    },
    put: async (_path: string, { data }: { data: { value: unknown; revision: number | null } }) => {
      if (data.revision !== (engine.stored?.revision ?? null)) {
        throw new Failure({
          __error__: true,
          type: 'user-variable-changed-error',
          revision: engine.stored?.revision ?? null,
        })
      }

      engine.stored = { value: data.value, revision: (engine.stored?.revision ?? 0) + 1 }
      return { revision: engine.stored.revision }
    },
  }),
}))

/** The store as one browser window holds it. */
function window() {
  setActivePinia(createPinia())
  return useUserVariables()
}

const NamesModel = z.array(z.string())

describe('user variables', () => {
  it('keep a change another window made first, reapplying their own to it', async () => {
    engine.stored = { value: [], revision: 1 }
    const first = window()
    const second = window()
    await first.get('a/b', NamesModel)
    await second.get('a/b', NamesModel)

    await first.update('a/b', NamesModel, (names) => [...(names ?? []), 'x'])
    const written = await second.update('a/b', NamesModel, (names) => [...(names ?? []), 'y'])

    expect(written).toEqual(['x', 'y'])
    expect(engine.stored).toEqual({ value: ['x', 'y'], revision: 3 })
  })

  it('create a variable the user does not have yet', async () => {
    engine.stored = null
    const only = window()

    await only.update('a/b', NamesModel, (names) => [...(names ?? []), 'x'])

    expect(engine.stored).toEqual({ value: ['x'], revision: 1 })
  })
})
