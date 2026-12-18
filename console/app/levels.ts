import type { Level } from '@/api/shared'

/** The semantic color a record of `level` is drawn in. */
export function levelColor(level: Level): 'neutral' | 'info' | 'warning' | 'error' {
  switch (level) {
    case 'debug':
      return 'neutral'
    case 'info':
      return 'info'
    case 'warning':
      return 'warning'
    case 'error':
    case 'critical':
      return 'error'
  }
}

/** How severe each level is, for picking the worst of several. */
export const levelSeverity: Record<Level, number> = {
  debug: 0,
  info: 1,
  warning: 2,
  error: 3,
  critical: 4,
}
