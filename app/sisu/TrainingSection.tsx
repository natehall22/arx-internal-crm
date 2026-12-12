/**
 * Sisu → Training: the rep's own training card and, for people Sisu lets see others, the Trainees list. Presentational
 * only (no hooks); data comes from `loadSisuTrainingView` (lib/training-progress-db.ts). Renders nothing when there is
 * nothing to show (no row, table not there, or a read failed). Light cards with dark text on purpose (readable in sun).
 */
import { TRAINING_DAY_COUNT } from '@/lib/training-progress'
import type { SisuTrainee, SisuTrainingCard, SisuTrainingView } from '@/lib/training-progress-db'

function dayLabel(card: SisuTrainingCard) {
  return card.currentDay == null ? `All ${TRAINING_DAY_COUNT} days done` : `Day ${card.currentDay} of ${TRAINING_DAY_COUNT}`
}

function GraduatedBadge() {
  return (
    <span className="inline-flex items-center rounded-full bg-emerald-700 px-2.5 py-1 text-sm font-bold text-white">Graduated</span>
  )
}

function OwnCard({ card }: { card: SisuTrainingCard }) {
  return (
    <div className="rounded-2xl border border-gray-300 bg-white p-4 text-[#2c2c2a]" data-testid="sisu-training-card">
      <div className="flex min-h-tap items-center justify-between gap-3">
        <h2 className="text-base font-bold text-[#2c2c2a]">Training</h2>
        {card.graduated && <GraduatedBadge />}
      </div>
      <p className="mt-1 text-2xl font-black text-[#2c2c2a]">{dayLabel(card)}</p>
      <p className="mt-1 text-sm text-gray-700">
        Quizzes passed {card.quizzesPassed} of {TRAINING_DAY_COUNT}
      </p>
      {card.allDaysDone && !card.graduated && <p className="mt-1 text-sm text-gray-700">Close your first sale to graduate.</p>}
    </div>
  )
}

function TraineeRow({ t }: { t: SisuTrainee }) {
  return (
    <li className="min-h-tap border-t border-gray-200 px-4 py-3 first:border-t-0" data-testid="sisu-trainee-row">
      <div className="flex items-center justify-between gap-3">
        <p className="min-w-0 truncate text-base font-semibold text-[#2c2c2a]">{t.name}</p>
        {t.graduated && <GraduatedBadge />}
      </div>
      <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 text-sm text-gray-700">
        <div>
          <dt className="inline">Day: </dt>
          <dd className="inline font-semibold text-[#2c2c2a]">{t.currentDay == null ? 'Done' : t.currentDay}</dd>
        </div>
        <div>
          <dt className="inline">Quizzes: </dt>
          <dd className="inline font-semibold text-[#2c2c2a]">
            {t.quizzesPassed}/{TRAINING_DAY_COUNT}
          </dd>
        </div>
        <div>
          <dt className="inline">First sale: </dt>
          <dd className="inline font-semibold text-[#2c2c2a]">{t.hasSale ? 'Yes' : 'No'}</dd>
        </div>
        <div className="col-span-2">
          <dt className="inline">Last active: </dt>
          <dd className="inline font-semibold text-[#2c2c2a]">{t.lastActive ?? 'Never'}</dd>
        </div>
      </dl>
    </li>
  )
}

export default function TrainingSection({ view }: { view: SisuTrainingView }) {
  if (!view.self && !view.trainees) return null
  return (
    <section className="space-y-3" aria-label="Training">
      {view.self && <OwnCard card={view.self} />}
      {view.trainees && (
        <div className="rounded-2xl border border-gray-300 bg-white text-[#2c2c2a]" data-testid="sisu-trainees">
          <h2 className="flex min-h-tap items-center px-4 pt-3 text-base font-bold text-[#2c2c2a]">Trainees</h2>
          <ul>
            {view.trainees.map((t) => (
              <TraineeRow key={t.userId} t={t} />
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
