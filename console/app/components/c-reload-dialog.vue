<script lang="ts" setup>
import { useEngine } from '@/api/engine'
import { describeReloadRefusal, type ReloadPlan, reloadFailures, reloadRow } from '@/api/reload'
import { Failure } from '@/errors'

/** Closes with the applied plan, or `false` when nothing was applied. */
const emit = defineEmits<{ close: [ReloadPlan | false] }>()

const engine = useEngine()

type ReloadDialogState =
  | { step: 'previewing'; notice: string | null }
  | { step: 'preview'; plan: ReloadPlan; notice: string | null }
  | { step: 'refused'; reason: string }
  | { step: 'applying'; plan: ReloadPlan }
  | { step: 'applied'; plan: ReloadPlan }
  | { step: 'unanswered'; plan: ReloadPlan }

let state = $ref<ReloadDialogState>({ step: 'previewing', notice: null })

const isReviewing = $computed(() => ['previewing', 'preview', 'applying'].includes(state.step))
const canApply = $computed(() => state.step === 'preview' && state.plan.changes.length > 0)

const shownPlan = $computed(() => ('plan' in state ? state.plan : null))
const rows = $computed(() => shownPlan?.changes.map(reloadRow) ?? [])
const failures = $computed(() => (state.step === 'applied' ? reloadFailures(state.plan) : []))

const summary = $computed(() => {
  switch (state.step) {
    case 'previewing':
      return 'Comparing the configuration file with the running engine.'
    case 'refused':
      return state.reason
    case 'preview':
    case 'applying':
      return state.plan.changes.length === 0
        ? 'The configuration matches the running engine, so a reload would change nothing.'
        : 'A reload would make these changes.'
    case 'applied':
      return state.plan.changes.length === 0
        ? 'The configuration matches the running engine, so nothing changed.'
        : failures.length > 0
          ? 'The reload made these changes, and part of it failed. The changes that succeeded stay applied.'
          : 'The reload made these changes.'
    case 'unanswered':
      return 'The engine did not answer, which a server restart causes by dropping this console’s connection. The engine log holds the outcome.'
  }
})

const notice = $computed(() =>
  state.step === 'previewing' || state.step === 'preview' ? state.notice : null,
)

async function preview(notice: string | null) {
  state = { step: 'previewing', notice }
  try {
    state = { step: 'preview', plan: await engine.reload({ dry_run: true }), notice }
  } catch (error) {
    state = { step: 'refused', reason: describeReloadRefusal(error) }
  }
}

async function apply() {
  if (state.step !== 'preview') {
    return
  }

  const plan = state.plan
  state = { step: 'applying', plan }
  try {
    const applied = await engine.reload({ dry_run: false, fingerprint: plan.fingerprint })
    state = { step: 'applied', plan: applied }
  } catch (error) {
    if (error instanceof Failure && error.error.type === 'reload-config-changed-error') {
      await preview(
        'The configuration file changed since the preview, so here are its changes now.',
      )
    } else if (!(error instanceof Failure) && plan.changes.some(({ type }) => type === 'server')) {
      state = { step: 'unanswered', plan }
    } else {
      state = { step: 'refused', reason: describeReloadRefusal(error) }
    }
  }
}

function close() {
  emit('close', state.step === 'applied' ? state.plan : false)
}

void preview(null)
</script>

<template>
  <c-modal
    title="Reload Configuration"
    :ui="{ content: 'w-[640px] max-w-[95vw]' }"
    @update:open="(open: boolean) => open || close()"
  >
    <template #body>
      <div class="flex flex-col gap-3">
        <c-text v-if="notice != null" class="text-warning" element="p" variant="body2">
          {{ notice }}
        </c-text>
        <c-text :class="state.step === 'refused' && 'text-error'" element="p" variant="body2">
          {{ summary }}
        </c-text>
        <div
          v-if="rows.length > 0"
          class="grid grid-cols-[auto_auto_1fr] items-baseline gap-x-4 gap-y-1"
          data-testid="reload-changes"
        >
          <c-text element="span" variant="th">Change</c-text>
          <c-text element="span" variant="th">Target</c-text>
          <c-text element="span" variant="th">Details</c-text>
          <template v-for="(row, index) in rows" :key="index">
            <c-text element="span" variant="body3">{{ row.change }}</c-text>
            <c-text element="span" variant="mono-sm">{{ row.target }}</c-text>
            <c-text class="text-muted" element="span" variant="body3">{{ row.details }}</c-text>
          </template>
        </div>
        <ul v-if="failures.length > 0" class="flex flex-col gap-1">
          <c-text
            v-for="(failure, index) in failures"
            :key="index"
            class="text-error"
            element="li"
            variant="body3"
          >
            {{ failure }}
          </c-text>
        </ul>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <template v-if="isReviewing">
          <c-button color="neutral" variant="ghost" @click="close">Cancel</c-button>
          <c-button :disabled="!canApply" :loading="state.step === 'applying'" @click="apply">
            Reload
          </c-button>
        </template>
        <c-button v-else color="neutral" variant="ghost" @click="close">Close</c-button>
      </div>
    </template>
  </c-modal>
</template>
