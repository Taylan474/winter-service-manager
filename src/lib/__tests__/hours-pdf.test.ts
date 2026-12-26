import { describe, it, expect } from 'vitest'
import {
  buildHoursPdf,
  durationMinutes,
  formatDecimalHours,
  formatDuration,
  groupAreaRuns,
  groupByArea,
  hoursPdfFilename,
  summarizeDays,
  HOURS_PDF_LEVELS,
  type HoursPdfLog,
  type HoursPdfOptions,
} from '../hours-pdf'

const street = (name: string, city: string, area: string | null, isBG = false) => ({
  name,
  isBG,
  city: { name: city },
  area: area ? { name: area } : null,
})

const logs: HoursPdfLog[] = [
  { date: '2026-12-22', start_time: '06:00', end_time: '06:30', street_id: 's1', activities: ['schnee'], street: street('Hauptstraße', 'Berlin', 'Nord') },
  { date: '2026-12-22', start_time: '06:30', end_time: '07:15', street_id: 's2', activities: ['salz'], street: street('Nebenstraße', 'Berlin', 'Nord', true) },
  { date: '2026-12-22', start_time: '08:00', end_time: '09:00', street_id: 's3', notes: 'Glatt', street: street('Ringweg', 'Potsdam', 'Süd') },
  // day 2, crosses midnight
  { date: '2026-12-23', start_time: '23:30', end_time: '00:15', street_id: 's1', street: street('Hauptstraße', 'Berlin', 'Nord') },
  // no Gebiet
  { date: '2026-12-21', start_time: '10:00', end_time: '10:20', street_id: 's4', street: street('Feldweg', 'Berlin', null) },
]

describe('hours-pdf helpers', () => {
  it('durationMinutes handles normal ranges, seconds and midnight', () => {
    expect(durationMinutes('08:00', '10:30')).toBe(150)
    expect(durationMinutes('08:00:00', '08:45:00')).toBe(45)
    expect(durationMinutes('23:30', '00:15')).toBe(45)
  })

  it('formats durations like the app and as decimal hours', () => {
    expect(formatDuration(150)).toBe('2h 30min')
    expect(formatDuration(5)).toBe('0h 5min')
    expect(formatDecimalHours(150)).toBe('2,50')
    expect(formatDecimalHours(20)).toBe('0,33')
  })

  it('summarizeDays: one row per day, sorted, with span and sum', () => {
    const days = summarizeDays(logs)
    expect(days.map(d => d.date)).toEqual(['2026-12-21', '2026-12-22', '2026-12-23'])

    const d22 = days[1]
    expect(d22.start).toBe('06:00')
    expect(d22.end).toBe('09:00')
    expect(d22.minutes).toBe(30 + 45 + 60)
    expect(d22.entries).toBe(3)
    expect(d22.streets).toBe(3)
    expect(d22.activities.sort()).toEqual(['salz', 'schnee'])
    expect(d22.dateLabel).toBe('22.12.2026')

    // End after midnight shown as clock time
    expect(days[2].start).toBe('23:30')
    expect(days[2].end).toBe('00:15')
    expect(days[2].minutes).toBe(45)
  })

  it('groupAreaRuns keeps one day chronological and splits rounds', () => {
    const day = logs.filter(l => l.date === '2026-12-22')
    const runs = groupAreaRuns(day)
    expect(runs.map(r => `${r.city}/${r.area}`)).toEqual(['Berlin/Nord', 'Potsdam/Süd'])
    expect(runs[0]).toMatchObject({ streets: 2, entries: 2, minutes: 75, start: '06:00', end: '07:15' })

    // Gebiet A 08-10, Gebiet B 10-11, Gebiet A again 12-15: three rows in time order
    const rounds: HoursPdfLog[] = [
      { date: '2026-12-24', start_time: '12:00', end_time: '15:00', street_id: 'a2', street: street('Ahornweg', 'Berlin', 'Nord') },
      { date: '2026-12-24', start_time: '08:00', end_time: '09:00', street_id: 'a1', street: street('Hauptstraße', 'Berlin', 'Nord') },
      { date: '2026-12-24', start_time: '09:00', end_time: '10:00', street_id: 'a2', street: street('Ahornweg', 'Berlin', 'Nord') },
      { date: '2026-12-24', start_time: '10:00', end_time: '11:00', street_id: 'b1', street: street('Ringweg', 'Potsdam', 'Süd') },
    ]
    expect(groupAreaRuns(rounds).map(r => `${r.area} ${r.start}-${r.end} ${r.minutes}`)).toEqual([
      'Nord 08:00-10:00 120',
      'Süd 10:00-11:00 60',
      'Nord 12:00-15:00 180',
    ])
  })

  it('groupAreaRuns splits the same Gebiet after a long pause only', () => {
    const sameArea: HoursPdfLog[] = [
      { date: '2026-12-24', start_time: '08:00', end_time: '10:00', street_id: 'a1', street: street('A', 'Berlin', 'Nord') },
      { date: '2026-12-24', start_time: '10:20', end_time: '10:50', street_id: 'a2', street: street('B', 'Berlin', 'Nord') }, // 20 min pause: same round
      { date: '2026-12-24', start_time: '12:00', end_time: '15:00', street_id: 'a1', street: street('A', 'Berlin', 'Nord') }, // long pause: new round
    ]
    expect(groupAreaRuns(sameArea).map(r => `${r.start}-${r.end}`)).toEqual(['08:00-10:50', '12:00-15:00'])
  })

  it('groupByArea sums the whole period per Gebiet, sorted by name', () => {
    const summary = groupByArea(logs)
    expect(summary.map(r => `${r.city}/${r.area}`)).toEqual(['Berlin/Nord', 'Berlin/Ohne Gebiet', 'Potsdam/Süd'])
    // Berlin/Nord worked on 2 days, street s1 counted once
    expect(summary[0]).toMatchObject({ days: 2, streets: 2, entries: 3, minutes: 30 + 45 + 45 })
  })

  it('hoursPdfFilename removes umlauts and unsafe characters', () => {
    expect(hoursPdfFilename('Jürgen Müßig', 'KW52_2026')).toBe('Arbeitsstunden_Juergen_Muessig_KW52_2026.pdf')
    expect(hoursPdfFilename('', '2026-12')).toBe('Arbeitsstunden_Mitarbeiter_2026-12.pdf')
  })
})

describe('buildHoursPdf', () => {
  const meta = { title: 'Arbeitsstunden', employeeName: 'Max Mustermann', periodLabel: 'KW 52', markBG: true }

  it.each(HOURS_PDF_LEVELS.map(l => l.id))('creates a PDF for level "%s"', (level) => {
    const options: HoursPdfOptions = { level, showActivities: true, showNotes: true, showSignature: true }
    const doc = buildHoursPdf(logs, meta, options)
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(1)
    const out = doc.output('arraybuffer')
    expect(out.byteLength).toBeGreaterThan(1000)
  })

  it('spreads many entries over several pages', () => {
    const many: HoursPdfLog[] = Array.from({ length: 120 }, (_, i) => ({
      date: `2026-12-${String((i % 28) + 1).padStart(2, '0')}`,
      start_time: '06:00',
      end_time: '06:30',
      street_id: `s${i}`,
      street: street(`Straße ${i}`, 'Berlin', 'Nord'),
    }))
    const doc = buildHoursPdf(many, meta, { level: 'detail', showActivities: true, showNotes: true, showSignature: false })
    expect(doc.getNumberOfPages()).toBeGreaterThan(1)
  })
})
