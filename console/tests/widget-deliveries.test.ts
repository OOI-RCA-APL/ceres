import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createWidget } from '@/workspace'
import { useWidgetDeliveries } from '@/workspace/delivery'

vi.mock('@/dialogs', () => ({ useDialogs: () => ({}) }))
vi.mock('@/navigation', () => ({ useNavigation: () => ({}) }))

describe('widget deliveries', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('hand a workspace everything sent to it once, in the order sent', () => {
    const deliveries = useWidgetDeliveries()
    const [first, second, other] = [
      createWidget('chart'),
      createWidget('table'),
      createWidget('meter'),
    ]
    deliveries.send('a', [first])
    deliveries.send('b', [other])
    deliveries.send('a', [second])

    expect(deliveries.take('a')).toEqual([first, second])
    expect(deliveries.take('a')).toEqual([])
    expect(deliveries.take('b')).toEqual([other])
  })
})
