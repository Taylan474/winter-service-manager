import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { useStreetDayData } from '../street-day'
import { supabase } from '../supabase'

vi.mock('../supabase', () => ({
  supabase: {
    from: vi.fn(),
    channel: vi.fn(),
    removeChannel: vi.fn(() => Promise.resolve()),
  },
}))

type Handler = (payload: unknown) => void

const tables: Record<string, unknown[]> = {}
const handlers: Record<string, Handler> = {}

function queryMock(table: string) {
  const q: Record<string, unknown> = {}
  ;['select', 'eq', 'in'].forEach((m) => {
    q[m] = vi.fn().mockReturnValue(q)
  })
  q.then = (resolve: (v: unknown) => unknown) => resolve({ data: tables[table] ?? [], error: null })
  return q
}

const DATE = '2026-01-10'

describe('useStreetDayData', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    tables.daily_street_status = [
      { street_id: 's1', status: 'erledigt', assigned_users: ['u1'], started_at: null, finished_at: null, current_round: 2 },
    ]
    tables.street_status_entries = [
      { id: 'e2', street_id: 's1', round_number: 2, status: 'erledigt', started_at: null, finished_at: null, assigned_users: [] },
      { id: 'e1', street_id: 's1', round_number: 1, status: 'erledigt', started_at: null, finished_at: null, assigned_users: [] },
    ]
    vi.mocked(supabase.from).mockImplementation(((table: string) => queryMock(table)) as never)
    const channel = {
      on: vi.fn((_e: string, opts: { table: string }, cb: Handler) => {
        handlers[opts.table] = cb
        return channel
      }),
      subscribe: vi.fn(() => channel),
    }
    vi.mocked(supabase.channel).mockReturnValue(channel as never)
  })

  it('loads statuses and sorted history for all streets with one channel', async () => {
    const { result } = renderHook(() => useStreetDayData(['s1', 's2'], DATE))
    await waitFor(() => expect(result.current.loaded).toBe(true))

    expect(result.current.statuses.get('s1')?.status).toBe('erledigt')
    expect(result.current.statuses.get('s1')?.current_round).toBe(2)
    expect(result.current.statuses.has('s2')).toBe(false)
    expect(result.current.history.get('s1')?.map((e) => e.round_number)).toEqual([1, 2])
    expect(supabase.channel).toHaveBeenCalledTimes(1)
  })

  it('applies realtime updates for its streets and ignores other streets / days', async () => {
    const { result } = renderHook(() => useStreetDayData(['s1', 's2'], DATE))
    await waitFor(() => expect(result.current.loaded).toBe(true))

    act(() => {
      handlers.daily_street_status({ eventType: 'UPDATE', new: { street_id: 's2', date: DATE, status: 'auf_dem_weg', current_round: 1 }, old: {} })
      handlers.daily_street_status({ eventType: 'UPDATE', new: { street_id: 'other', date: DATE, status: 'erledigt' }, old: {} })
      handlers.daily_street_status({ eventType: 'UPDATE', new: { street_id: 's1', date: '2026-01-11', status: 'offen' }, old: {} })
    })

    expect(result.current.statuses.get('s2')?.status).toBe('auf_dem_weg')
    expect(result.current.statuses.has('other')).toBe(false)
    expect(result.current.statuses.get('s1')?.status).toBe('erledigt')
  })

  it('patchStatus updates locally', async () => {
    const { result } = renderHook(() => useStreetDayData(['s1'], DATE))
    await waitFor(() => expect(result.current.loaded).toBe(true))
    act(() => result.current.patchStatus('s1', { status: 'offen' }))
    expect(result.current.statuses.get('s1')?.status).toBe('offen')
    expect(result.current.statuses.get('s1')?.current_round).toBe(2)
  })
})
