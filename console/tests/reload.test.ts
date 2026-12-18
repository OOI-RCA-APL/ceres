import { describe, expect, it } from 'vitest'

import { ReloadPlanModel, reloadFailures, reloadRow } from '@/api/reload'

const plan = ReloadPlanModel.parse({
  fingerprint: 'abc',
  applied: true,
  changes: [
    { type: 'settings', changed: ['console.title'] },
    {
      type: 'component',
      action: 'create',
      address: '@b',
      changed: [],
      referenced: null,
      running: false,
      errors: [
        {
          type: 'component-init-exception-error',
          address: '@b',
          exception: { type: 'ValueError', message: 'bad', traceback: [] },
        },
      ],
    },
    {
      type: 'component',
      action: 'recreate',
      address: '@a',
      changed: ['rate'],
      referenced: null,
      running: true,
      errors: [],
    },
    {
      type: 'component',
      action: 'recreate',
      address: '@c',
      changed: [],
      referenced: '@a',
      running: false,
      errors: [],
    },
    { type: 'server', changed: ['http.port'], failure: null },
  ],
  errors: [
    {
      type: 'component-validation-error',
      address: '@d',
      problems: [{ type: 'missing', location: ['items', 0, 'name'], message: 'Required' }],
    },
    { type: 'component-from-a-newer-engine', address: '@e' },
  ],
})

describe('reload plan', () => {
  it('lists each change as a row', () => {
    expect(plan.changes.map(reloadRow)).toEqual([
      { change: 'Assign Settings', target: '', details: 'console.title' },
      { change: 'Create', target: '@b', details: '' },
      { change: 'Recreate', target: '@a', details: 'rate. Stops and starts again.' },
      { change: 'Recreate', target: '@c', details: 'References @a.' },
      {
        change: 'Restart Server',
        target: '',
        details: "http.port. Open connections drop, this console's included.",
      },
    ])
  })

  it('describes each failure, an unknown error type included', () => {
    expect(reloadFailures(plan)).toEqual([
      'Create @b failed. @b raised while starting. ValueError: bad',
      '@d has an invalid configuration. items.0.name: Required',
      'The engine reported an error.',
    ])
  })
})
