// Time-zone date math (Sunday alignment, DST-safe local-to-UTC) used by
// lib/setter-ramp-utils.ts for its open-ended tenure-week windows.
// (Renamed from program-444-utils.ts when the Sisu 444 bonus was retired, 2026-12-02.)

export type TimeZoneParts = {
  year: number
  month: number
  day: number
  weekday: string
}

export const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
}

export function getTimeZoneParts(date: Date, timezone: string): TimeZoneParts {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })

  const parts = formatter.formatToParts(date)
  const partMap = new Map(parts.map((part) => [part.type, part.value]))

  const weekday = partMap.get('weekday')
  const year = partMap.get('year')
  const month = partMap.get('month')
  const day = partMap.get('day')

  if (!weekday || !year || !month || !day) {
    throw new Error('Unable to compute timezone date parts')
  }

  return {
    year: Number(year),
    month: Number(month),
    day: Number(day),
    weekday,
  }
}

export function addDaysToDateParts(
  dateParts: Pick<TimeZoneParts, 'year' | 'month' | 'day'>,
  days: number
): Pick<TimeZoneParts, 'year' | 'month' | 'day'> {
  const date = new Date(Date.UTC(dateParts.year, dateParts.month - 1, dateParts.day + days, 12, 0, 0))
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  }
}

export function getOffsetMilliseconds(utcDate: Date, timezone: string): number {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })

  const parts = formatter.formatToParts(utcDate)
  const partMap = new Map(parts.map((part) => [part.type, part.value]))
  const year = partMap.get('year')
  const month = partMap.get('month')
  const day = partMap.get('day')
  const hour = partMap.get('hour')
  const minute = partMap.get('minute')
  const second = partMap.get('second')

  if (!year || !month || !day || !hour || !minute || !second) {
    throw new Error('Unable to compute timezone offset')
  }

  const localAsUtc = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second)
  )

  return localAsUtc - utcDate.getTime()
}

export function zonedDateTimeToUtcIso(
  dateParts: Pick<TimeZoneParts, 'year' | 'month' | 'day'>,
  timezone: string,
  hour: number,
  minute: number,
  second: number
): string {
  const localAsUtc = Date.UTC(dateParts.year, dateParts.month - 1, dateParts.day, hour, minute, second)
  let utcTime = localAsUtc - getOffsetMilliseconds(new Date(localAsUtc), timezone)
  utcTime = localAsUtc - getOffsetMilliseconds(new Date(utcTime), timezone)
  return new Date(utcTime).toISOString()
}
