import type { Activity } from '../types'
import { importFingerprint, type MonthlyPlanActivity, type MonthlyPlanImport } from './monthlyPlanExchange'

export type ReplacementScope = 'imported' | 'month'
export const mayArchive = (activity: Activity, period: string, protectedIds: ReadonlySet<string>) =>
  activity.date.slice(0, 7) === period && !activity.isArchived
  && (activity.status === 'PROGRAMADA' || activity.status === 'REPROGRAMADA')
  && !activity.report && activity.men == null && activity.women == null && activity.totalParticipants == null
  && !activity.summary?.trim() && !protectedIds.has(activity.id)

const detailKey = (activity: Pick<Activity, 'delegationId' | 'date' | 'topic' | 'time' | 'municipality' | 'location'>) =>
  JSON.stringify([importFingerprint(activity), activity.time.trim(), activity.municipality.trim().toLocaleLowerCase('es-NI'), activity.location.trim().toLocaleLowerCase('es-NI')])

function sameImportedActivity(incoming: MonthlyPlanActivity, existing: Activity) {
  if (incoming.monthlyPlanSourceId && existing.monthlyPlanSourceId) return incoming.monthlyPlanSourceId === existing.monthlyPlanSourceId
  return detailKey(incoming) === detailKey(existing)
}

export function planMonthlyReplacement(current: Activity[], incoming: MonthlyPlanImport, scope: ReplacementScope, protectedIds: ReadonlySet<string>, now: string, newId: () => string) {
  const { period } = incoming
  if (!incoming.activities.length || incoming.activities.some(a => a.date.slice(0, 7) !== period)) throw new Error('El archivo debe contener solamente actividades del mes a reemplazar.')
  const monthRows = current.filter(a => a.date.slice(0, 7) === period && !a.isArchived)
  const toArchive = monthRows.filter(a => mayArchive(a, period, protectedIds) && (scope === 'month' || a.monthlyPlanPeriod === period))
  const archiveIds = new Set(toArchive.map(a => a.id))
  const preserved = monthRows.filter(a => !archiveIds.has(a.id))
  const inserted: Activity[] = []
  let skipped = 0
  for (const a of incoming.activities) {
    if (preserved.some(old => sameImportedActivity(a, old)) || inserted.some(old => sameImportedActivity(a, old))) { skipped++; continue }
    inserted.push({
      ...a, monthlyPlanPeriod: period, id: newId(), status: 'PROGRAMADA',
      men: null, women: null, totalParticipants: null, summary: '', cancellationReason: '', rescheduleReason: '', originalDate: null,
      createdAt: now, updatedAt: now, statusHistory: [], weeklyReportStatus: 'PENDIENTE',
    })
  }
  return { toArchive, inserted, archived: toArchive.length, imported: inserted.length, preserved: preserved.length, skipped }
}
