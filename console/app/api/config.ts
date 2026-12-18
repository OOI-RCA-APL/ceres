import { defineStore } from 'pinia'
import { computed } from 'vue'
import * as z from 'zod'

import { useClient, useQuery } from '@/api/client'

export type ConsoleConfig = z.infer<typeof ConsoleConfigModel>
export const ConsoleConfigModel = z.object({
  title: z.string().nullish(),
  label: z.string().nullish(),
  icon: z.string().nullish(),
  favicon: z.string().nullish(),
})

export const useConfig = defineStore('config', () => {
  const client = useClient()

  async function getConsole(): Promise<ConsoleConfig> {
    return await client.get('/api/config/console', {
      parse: ConsoleConfigModel,
    })
  }

  const consoleQuery = useQuery({
    queryKey: ['config'],
    queryFn: getConsole,
    retry: true,
  })

  const console = computed(() => consoleQuery.data.value ?? <ConsoleConfig>{})

  return {
    console,
    ...consoleQuery,
  }
})
