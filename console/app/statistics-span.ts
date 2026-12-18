import type { RecordCountBucket } from '@/api/records'
import { duration, utc } from '@/time'

/** A span of recent history that the Engine page and a component's statistics all show at once. */
export type StatisticsSpan = (typeof statisticsSpanNames)[number]

export const statisticsSpanNames = ['hour', 'day', 'week', 'month', 'year'] as const

type StatisticsSpanInfo = {
  label: string
  hours: number
  /** The count bucket that draws this span as a readable number of bars. */
  bucket: RecordCountBucket
}

export const statisticsSpans: Record<StatisticsSpan, StatisticsSpanInfo> = {
  hour: { label: 'Last Hour', hours: 1, bucket: 'hour' },
  day: { label: 'Last Day', hours: 24, bucket: 'hour' },
  week: { label: 'Last Week', hours: 7 * 24, bucket: 'day' },
  month: { label: 'Last Month', hours: 30 * 24, bucket: 'day' },
  year: { label: 'Last Year', hours: 365 * 24, bucket: 'month' },
}

/** When `span` starts, counted back from now. */
export function statisticsSpanStart(span: StatisticsSpan): string {
  return utc().subtract(duration(statisticsSpans[span].hours, 'h')).format()
}
