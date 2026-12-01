import * as z from 'zod'

import { Failure } from '@/errors'

/** A Python exception the engine caught, as it reports one. */
export type ReloadException = z.infer<typeof ReloadExceptionModel>
export const ReloadExceptionModel = z.object({
  type: z.string(),
  message: z.string(),
})

/** One reason a configuration or a component in it failed, told apart by `type`. Types the
console does not know parse as `unknown`, so a newer engine still answers with a readable plan.
*/
export type ReloadError =
  | { type: 'config-invalid-source-error'; message: string }
  | { type: 'config-read-error'; message: string }
  | { type: 'config-parse-error'; message?: string | null; location?: ReloadParseLocation | null }
  | { type: 'config-validation-error'; problems: ReloadProblem[] }
  | { type: 'config-combined-error'; errors: ReloadError[] }
  | { type: 'component-validation-error'; address: string; problems: ReloadProblem[] }
  | { type: 'component-init-exception-error'; address: string; exception: ReloadException }
  | { type: 'component-reference-invalid-error'; address: string; expected: string; actual: string }
  | { type: 'component-job-invalid-error'; message: string }
  | { type: 'component-unexpected-error'; exception: ReloadException }
  | { type: 'component-combined-error'; errors: ReloadError[] }
  | { type: 'unknown' }

/** One invalid value in a component's configuration. */
export type ReloadProblem = z.infer<typeof ReloadProblemModel>
export const ReloadProblemModel = z.object({
  location: z.array(z.union([z.string(), z.number()])),
  message: z.string(),
})

/** Where in the configuration file parsing stopped. */
export type ReloadParseLocation = z.infer<typeof ReloadParseLocationModel>
export const ReloadParseLocationModel = z.object({ line: z.number(), column: z.number() })

export const ReloadErrorModel: z.ZodType<ReloadError> = z.lazy(() =>
  z.union([
    z.discriminatedUnion('type', [
      z.object({ type: z.literal('config-invalid-source-error'), message: z.string() }),
      z.object({ type: z.literal('config-read-error'), message: z.string() }),
      z.object({
        type: z.literal('config-parse-error'),
        message: z.string().nullish(),
        location: ReloadParseLocationModel.nullish(),
      }),
      z.object({
        type: z.literal('config-validation-error'),
        problems: z.array(ReloadProblemModel),
      }),
      z.object({ type: z.literal('config-combined-error'), errors: z.array(ReloadErrorModel) }),
      z.object({
        type: z.literal('component-validation-error'),
        address: z.string(),
        problems: z.array(ReloadProblemModel),
      }),
      z.object({
        type: z.literal('component-init-exception-error'),
        address: z.string(),
        exception: ReloadExceptionModel,
      }),
      z.object({
        type: z.literal('component-reference-invalid-error'),
        address: z.string(),
        expected: z.string(),
        actual: z.string(),
      }),
      z.object({ type: z.literal('component-job-invalid-error'), message: z.string() }),
      z.object({ type: z.literal('component-unexpected-error'), exception: ReloadExceptionModel }),
      z.object({
        type: z.literal('component-combined-error'),
        errors: z.array(ReloadErrorModel),
      }),
    ]),
    z.object({ type: z.string() }).transform(() => ({ type: 'unknown' as const })),
  ]),
)

export type ReloadComponentAction = z.infer<typeof ReloadComponentActionModel>
export const ReloadComponentActionModel = z.enum(['create', 'recreate', 'remove'])

/** One change a reload makes, told apart by `type`. */
export type ReloadChange = z.infer<typeof ReloadChangeModel>
export const ReloadChangeModel = z.discriminatedUnion('type', [
  z.object({ type: z.literal('settings'), changed: z.array(z.string()) }),
  z.object({
    type: z.literal('database'),
    changed: z.array(z.string()),
    failure: ReloadExceptionModel.nullish(),
  }),
  z.object({
    type: z.literal('server'),
    changed: z.array(z.string()),
    failure: ReloadExceptionModel.nullish(),
  }),
  z.object({
    type: z.literal('component'),
    action: ReloadComponentActionModel,
    address: z.string(),
    changed: z.array(z.string()),
    /** The changed component this one references, for one recreated to rebind it. */
    referenced: z.string().nullish(),
    /** Whether the component runs now. A recreated one that runs starts again afterward. */
    running: z.boolean(),
    errors: z.array(ReloadErrorModel),
  }),
])

/** What a reload changes, before it runs or as it ran. */
export type ReloadPlan = z.infer<typeof ReloadPlanModel>
export const ReloadPlanModel = z.object({
  /** SHA-256 of the configuration file, which an applied reload names to refuse a changed one. */
  fingerprint: z.string().nullable(),
  applied: z.boolean(),
  changes: z.array(ReloadChangeModel),
  /** References that do not resolve once every change has run. */
  errors: z.array(ReloadErrorModel),
})

export type ReloadRequest = {
  dry_run: boolean
  fingerprint?: string | null
}

/** One row of a plan as the console and the CLI show it. */
export type ReloadRow = {
  change: string
  target: string
  details: string
}

const actionLabels: Record<ReloadComponentAction, string> = {
  create: 'Create',
  recreate: 'Recreate',
  remove: 'Remove',
}

/** Describe `change` as a row, in the words `ceres reload` prints. */
export function reloadRow(change: ReloadChange): ReloadRow {
  switch (change.type) {
    case 'settings':
      return { change: 'Assign Settings', target: '', details: change.changed.join(', ') }
    case 'database':
      return {
        change: 'Reconnect Database',
        target: '',
        details: `${change.changed.join(', ')}. Every component stops and running ones start again.`,
      }
    case 'server':
      return {
        change: 'Restart Server',
        target: '',
        details: `${change.changed.join(', ')}. Open connections drop, this console's included.`,
      }
    case 'component':
      return {
        change: actionLabels[change.action],
        target: change.address,
        details: componentDetails(change),
      }
  }
}

function componentDetails(change: Extract<ReloadChange, { type: 'component' }>): string {
  const reason =
    change.referenced != null
      ? `References ${change.referenced}.`
      : change.changed.length > 0
        ? `${change.changed.join(', ')}.`
        : ''

  const effect = !change.running
    ? ''
    : change.action === 'recreate'
      ? 'Stops and starts again.'
      : change.action === 'remove'
        ? 'Stops.'
        : ''

  return [reason, effect].filter((part) => part !== '').join(' ')
}

/** Describe `error` in one or more sentences. */
export function describeReloadError(error: ReloadError): string {
  switch (error.type) {
    case 'config-invalid-source-error':
    case 'config-read-error':
      return error.message
    case 'config-parse-error': {
      const place = error.location == null ? '' : ` at line ${error.location.line}`
      return `The configuration file does not parse${place}. ${error.message ?? ''}`.trim()
    }
    case 'config-validation-error':
      return ['The configuration is invalid.', ...error.problems.map(describeProblem)].join(' ')
    case 'config-combined-error':
      return error.errors.map(describeReloadError).join(' ')
    case 'component-validation-error':
      return [
        `${error.address} has an invalid configuration.`,
        ...error.problems.map(describeProblem),
      ].join(' ')
    case 'component-init-exception-error':
      return `${error.address} raised while starting. ${describeException(error.exception)}`
    case 'component-reference-invalid-error':
      return `${error.address} references a ${error.actual} where it expects a ${error.expected}.`
    case 'component-job-invalid-error':
      return error.message
    case 'component-unexpected-error':
      return describeException(error.exception)
    case 'component-combined-error':
      return error.errors.map(describeReloadError).join(' ')
    case 'unknown':
      return 'The engine reported an error.'
  }
}

function describeProblem(problem: ReloadProblem): string {
  return `${problem.location.join('.')}: ${problem.message}`
}

function describeException(exception: ReloadException): string {
  return `${exception.type}: ${exception.message}`
}

/** Describe why the engine refused a reload or its preview. */
export function describeReloadRefusal(error: unknown): string {
  if (!(error instanceof Failure)) {
    return 'The engine did not answer.'
  }

  const info = error.error as { type: string; error?: unknown }
  switch (info.type) {
    case 'reload-config-path-not-set-error':
      return 'The engine was started without a configuration file, so it has none to reload.'
    case 'reload-config-changed-error':
      return 'The configuration file changed since this preview.'
    case 'not-permitted-error':
      return 'Only an administrator may reload the configuration.'
    case 'reload-config-invalid-error': {
      const cause = ReloadErrorModel.safeParse(info.error)
      return cause.success ? describeReloadError(cause.data) : 'The configuration is invalid.'
    }
  }

  return `The server responded with "${info.type}".`
}

/** Every failure of an applied reload, one sentence group each, empty when it all succeeded. */
export function reloadFailures(plan: ReloadPlan): string[] {
  const failures: string[] = []
  for (const change of plan.changes) {
    switch (change.type) {
      case 'database':
        if (change.failure != null) {
          failures.push(`Reconnecting the database failed. ${describeException(change.failure)}`)
        }

        break
      case 'server':
        if (change.failure != null) {
          failures.push(`Restarting the server failed. ${describeException(change.failure)}`)
        }

        break
      case 'component':
        for (const error of change.errors) {
          const label = `${actionLabels[change.action]} ${change.address}`
          failures.push(`${label} failed. ${describeReloadError(error)}`)
        }

        break
      case 'settings':
        break
    }
  }

  return [...failures, ...plan.errors.map(describeReloadError)]
}
