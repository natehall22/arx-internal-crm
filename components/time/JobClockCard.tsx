'use client'

import { ClockHereButton, ClockPanel } from './ClockPanel'
import { ReadOnlyDayStatus } from './DayClockCard'
import { useClock, usePresence } from './useClock'

/**
 * Job page "Time clock" card (company switch on): the signed-in person clocks themselves in on this job; a crew lead
 * clocks in their crew (everyone ticked; uncheck whoever is absent). Same taps, queue and rules as the crew phone link.
 */
export default function JobClockCard({ jobId, jobLabel }: { jobId: string; jobLabel: string }) {
  const clock = useClock('/api/time/clock')
  const [present, setPresent] = usePresence(clock)
  if (clock.loadError === 'off' || !clock.state || clock.state.people.length === 0) return null
  // Only the crew lead clocks the crew in at jobs: a plain member sees the status.
  if (clock.state.people.every((p) => p.readOnly)) return <ReadOnlyDayStatus person={clock.state.people[0]} tz={clock.state.timeZone} title="My time" clock={clock} />
  const crew = clock.state.people.length > 1
  return (
    <div className="flex flex-col gap-2">
      <ClockPanel
        clock={clock}
        selected={present}
        setSelected={setPresent}
        title={crew ? 'Crew time' : 'My time'}
        placeLabel={(o) => (o.jobId === jobId ? jobLabel : 'another job')}
      />
      <div className="grid grid-cols-2 gap-2">
        <ClockHereButton clock={clock} where={{ jobId }} selected={present} selfOnly={!crew} />
      </div>
    </div>
  )
}
