import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import StreetRow from '../StreetRow'
import { supabase } from '../../lib/supabase'
import { StreetDayContext, DEFAULT_DAY_STATUS, type StreetDay, type DayStatus, type StatusEntry } from '../../lib/street-day'
import { quickMarkDone, startNewRounds, undoNewRound } from '../../lib/street-status'

// StreetRow no longer loads anything itself: status, history and users come
// from StreetDayContext (one request + one realtime channel per page).

vi.mock('../../lib/supabase', () => ({
  supabase: {
    from: vi.fn(),
    channel: vi.fn(),
    removeChannel: vi.fn(),
  },
}))

vi.mock('../../lib/street-status', () => ({
  quickMarkDone: vi.fn(async (ids: string[], _date: string, team: string[]) => new Map(ids.map((id) => [id, team]))),
  startNewRounds: vi.fn(async (ids: string[]) => ids),
  undoNewRound: vi.fn(async () => null),
}))

vi.mock('../../lib/notify', () => ({ notify: vi.fn() }))

vi.mock('../../lib/company-config', async () => {
  const actual = await vi.importActual<typeof import('../../lib/company-config')>('../../lib/company-config')
  return { ...actual, FEATURE_FLAGS: { ...actual.FEATURE_FLAGS, enableBGFilter: true } }
})

// TeamCompletionModal loads users etc. - not needed here
vi.mock('../TeamCompletionModal', () => ({
  default: (props: { closeLabel?: string; onClose: () => void }) => (
    <div data-testid="team-modal">
      <button onClick={props.onClose}>{props.closeLabel}</button>
    </div>
  ),
}))

const createChainableMock = () => {
  const mock: Record<string, unknown> = {}
  ;['select', 'insert', 'update', 'delete', 'eq', 'upsert'].forEach((m) => {
    mock[m] = vi.fn().mockReturnValue(mock)
  })
  mock.then = vi.fn((resolve: (v: unknown) => unknown) => resolve({ data: null, error: null }))
  return mock
}

const street = { id: 'street-1', name: 'Hauptstraße', isBG: false }
const today = new Date().toISOString().split('T')[0]

function renderRow(
  opts: {
    status?: Partial<DayStatus> | null
    history?: StatusEntry[]
    loaded?: boolean
    role?: 'admin' | 'mitarbeiter' | null
    streetOverride?: typeof street
    disabled?: boolean
  } = {}
) {
  const patchStatus = vi.fn()
  const statuses = new Map<string, DayStatus>()
  if (opts.status !== null) statuses.set(street.id, { ...DEFAULT_DAY_STATUS, ...(opts.status ?? {}) })
  const value: StreetDay = {
    dateString: today,
    currentUserId: 'me',
    users: [
      { id: 'me', name: 'Max Mustermann' },
      { id: 'u2', name: 'Anna Schmidt' },
    ],
    statuses,
    history: new Map(opts.history ? [[street.id, opts.history]] : []),
    loaded: opts.loaded ?? true,
    patchStatus,
    refresh: vi.fn(async () => {}),
  }
  const utils = render(
    <StreetDayContext.Provider value={value}>
      <StreetRow street={opts.streetOverride ?? street} role={opts.role === undefined ? 'mitarbeiter' : opts.role} disabled={opts.disabled} />
    </StreetDayContext.Provider>
  )
  return { ...utils, patchStatus }
}

describe('StreetRow', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(supabase.from).mockImplementation(() => createChainableMock() as never)
  })

  it('does not load data or open a realtime channel itself', () => {
    renderRow()
    expect(supabase.from).not.toHaveBeenCalled()
    expect(supabase.channel).not.toHaveBeenCalled()
  })

  it('shows street name and loading state until the page data is loaded', () => {
    renderRow({ loaded: false })
    expect(screen.getByText('Hauptstraße')).toBeInTheDocument()
    expect(screen.getByText('Lädt...')).toBeInTheDocument()
  })

  it('treats a street without status row as "offen" (no insert on view)', () => {
    renderRow({ status: null })
    expect(screen.getByRole('combobox')).toHaveValue('offen')
    expect(supabase.from).not.toHaveBeenCalled()
  })

  it('shows BG badge only for BG streets', () => {
    const { unmount } = renderRow({ streetOverride: { ...street, isBG: true } })
    expect(screen.getByText('BG')).toBeInTheDocument()
    unmount()
    renderRow()
    expect(screen.queryByText('BG')).not.toBeInTheDocument()
  })

  it('labels the done option "Erledigt + Zeit" while not done, "Erledigt" when done', () => {
    const { unmount } = renderRow()
    expect(screen.getByRole('option', { name: 'Erledigt + Zeit' })).toBeInTheDocument()
    unmount()
    renderRow({ status: { status: 'erledigt' } })
    expect(screen.getByRole('option', { name: 'Erledigt' })).toBeInTheDocument()
  })

  it('shows "Runde X" badge only after round 1', () => {
    const { unmount } = renderRow({ status: { current_round: 3 } })
    expect(screen.getByText('Runde 3')).toBeInTheDocument()
    unmount()
    renderRow()
    expect(screen.queryByText(/^Runde \d/)).not.toBeInTheDocument()
  })

  it('applies the status class to the select', () => {
    renderRow({ status: { status: 'auf_dem_weg' } })
    expect(screen.getByRole('combobox')).toHaveClass('status-auf_dem_weg')
  })

  it('choosing "Auf dem Weg" saves the status and updates locally', async () => {
    const user = userEvent.setup()
    const { patchStatus } = renderRow()
    await user.selectOptions(screen.getByRole('combobox'), 'auf_dem_weg')
    expect(patchStatus).toHaveBeenCalledWith('street-1', expect.objectContaining({ status: 'auf_dem_weg' }))
    await waitFor(() => expect(supabase.from).toHaveBeenCalledWith('daily_street_status'))
    expect(supabase.from).toHaveBeenCalledWith('street_status_entries')
  })

  it('choosing "Erledigt + Zeit" opens the time popup with "Ohne Arbeitszeit schließen"', async () => {
    const user = userEvent.setup()
    renderRow()
    await user.selectOptions(screen.getByRole('combobox'), 'erledigt')
    expect(screen.getByTestId('team-modal')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ohne Arbeitszeit schließen' })).toBeInTheDocument()
  })

  it('going back to "offen" asks first and only then deletes work time', async () => {
    const user = userEvent.setup()
    renderRow({ status: { status: 'erledigt' } })
    await user.selectOptions(screen.getByRole('combobox'), 'offen')

    expect(screen.getByText('Wieder auf offen setzen?')).toBeInTheDocument()
    expect(supabase.from).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Auf offen setzen' }))
    await waitFor(() => expect(supabase.from).toHaveBeenCalledWith('work_logs'))
  })

  it('cancelling the "offen" question changes nothing', async () => {
    const user = userEvent.setup()
    const { patchStatus } = renderRow({ status: { status: 'erledigt' } })
    await user.selectOptions(screen.getByRole('combobox'), 'offen')
    await user.click(screen.getByRole('button', { name: 'Abbrechen' }))
    expect(patchStatus).not.toHaveBeenCalled()
    expect(supabase.from).not.toHaveBeenCalled()
  })

  it('"Erledigt (ohne Zeit)" marks done in one tap with the remembered team', async () => {
    const user = userEvent.setup()
    const { patchStatus } = renderRow()
    await user.click(screen.getByRole('button', { name: 'Erledigt ohne Zeit' }))
    expect(quickMarkDone).toHaveBeenCalledWith(['street-1'], today, ['me'], 'me')
    await waitFor(() =>
      expect(patchStatus).toHaveBeenCalledWith('street-1', expect.objectContaining({ status: 'erledigt' }))
    )
  })

  it('"Neue Runde" is only shown for done streets and asks before starting', async () => {
    const user = userEvent.setup()
    const { unmount } = renderRow()
    expect(screen.queryByRole('button', { name: /Neue Runde/ })).not.toBeInTheDocument()
    unmount()

    const { patchStatus } = renderRow({ status: { status: 'erledigt', current_round: 1 } })
    await user.click(screen.getByRole('button', { name: /Neue Runde/ }))
    expect(screen.getByText('Neue Runde starten?')).toBeInTheDocument()
    expect(startNewRounds).not.toHaveBeenCalled()

    await user.click(screen.getAllByRole('button', { name: 'Neue Runde' }).at(-1)!)
    expect(startNewRounds).toHaveBeenCalledWith(['street-1'], today, 'me')
    await waitFor(() =>
      expect(patchStatus).toHaveBeenCalledWith('street-1', expect.objectContaining({ status: 'offen', current_round: 2 }))
    )
  })

  it('"Runde zurücknehmen" undoes an accidental new round back to the previous round', async () => {
    const user = userEvent.setup()
    const { unmount } = renderRow({ status: { status: 'offen', current_round: 1 } })
    expect(screen.queryByRole('button', { name: /Runde zurücknehmen/ })).not.toBeInTheDocument()
    unmount()

    const { patchStatus } = renderRow({
      status: { status: 'offen', current_round: 2 },
      history: [
        { id: 'e1', street_id: 'street-1', round_number: 1, status: 'erledigt', started_at: '2025-01-15T08:00:00Z', finished_at: '2025-01-15T09:00:00Z', assigned_users: ['u2'] },
        { id: 'e2', street_id: 'street-1', round_number: 2, status: 'offen', started_at: null, finished_at: null, assigned_users: [] },
      ],
    })
    await user.click(screen.getByRole('button', { name: /Runde zurücknehmen/ }))
    expect(screen.getByText('Neue Runde rückgängig machen?')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Rückgängig machen' }))

    expect(undoNewRound).toHaveBeenCalledWith('street-1', today)
    await waitFor(() =>
      expect(patchStatus).toHaveBeenCalledWith('street-1', expect.objectContaining({
        status: 'erledigt', current_round: 1, assigned_users: ['u2'], finished_at: '2025-01-15T09:00:00Z',
      }))
    )
  })

  it('no undo button once the new round is being worked on', () => {
    renderRow({ status: { status: 'auf_dem_weg', current_round: 2 } })
    expect(screen.queryByRole('button', { name: /Runde zurücknehmen/ })).not.toBeInTheDocument()
  })

  it('shows team assignment only while "auf dem Weg" and saves toggles', async () => {
    const user = userEvent.setup()
    const { unmount } = renderRow()
    expect(screen.queryByText('Mitarbeiter zuweisen:')).not.toBeInTheDocument()
    unmount()

    const { patchStatus } = renderRow({ status: { status: 'auf_dem_weg', assigned_users: ['me'] } })
    expect(screen.getByText('Mitarbeiter zuweisen:')).toBeInTheDocument()
    expect(screen.getByText('1 von 2 ausgewählt')).toBeInTheDocument()
    await user.click(screen.getByLabelText('Anna Schmidt'))
    expect(patchStatus).toHaveBeenCalledWith('street-1', { assigned_users: ['me', 'u2'] })
  })

  it('shows times, duration and assigned names', () => {
    renderRow({
      status: {
        status: 'erledigt',
        started_at: '2025-01-15T08:00:00Z',
        finished_at: '2025-01-15T09:30:00Z',
        assigned_users: ['me', 'u2'],
      },
    })
    expect(screen.getByText(/Start:/)).toBeInTheDocument()
    expect(screen.getByText(/Fertig:/)).toBeInTheDocument()
    expect(screen.getByText(/1h 30min/)).toBeInTheDocument()
    expect(screen.getByText(/Max Mustermann, Anna Schmidt/)).toBeInTheDocument()
  })

  it('handles midnight crossover in duration', () => {
    renderRow({ status: { status: 'erledigt', started_at: '2025-01-15T23:55:00Z', finished_at: '2025-01-16T00:25:00Z' } })
    expect(screen.getByText(/0h 30min/)).toBeInTheDocument()
  })

  it('shows completed rounds in the history', async () => {
    const user = userEvent.setup()
    renderRow({
      history: [
        { id: 'e1', street_id: 'street-1', round_number: 1, status: 'erledigt', started_at: '2025-01-15T08:00:00Z', finished_at: '2025-01-15T09:00:00Z', assigned_users: ['u2'] },
        { id: 'e2', street_id: 'street-1', round_number: 2, status: 'offen', started_at: null, finished_at: null, assigned_users: [] },
      ],
    })
    await user.click(screen.getByText(/1 abgeschlossene Runde/))
    expect(screen.getByText('Runde 1')).toBeInTheDocument()
    expect(screen.getByText(/Anna Schmidt/)).toBeInTheDocument()
  })

  it('without a role or in multi-select mode nothing can be changed', () => {
    const { unmount } = renderRow({ role: null })
    expect(screen.getByRole('combobox')).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Erledigt ohne Zeit' })).not.toBeInTheDocument()
    unmount()
    renderRow({ disabled: true })
    expect(screen.getByRole('combobox')).toBeDisabled()
  })
})
