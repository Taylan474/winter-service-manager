import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import AreaGroup from '../AreaGroup'

// Rows themselves are tested in StreetRow.test.tsx
vi.mock('../StreetRow', () => ({ default: ({ street }: { street: { name: string } }) => <div>{street.name}</div> }))
vi.mock('../StreetManager', () => ({ default: () => null }))

const streets = [
  { id: 's1', name: 'Amselweg', isBG: false },
  { id: 's2', name: 'Birkenweg', isBG: false },
] as never[]

function renderArea(props: Partial<React.ComponentProps<typeof AreaGroup>> = {}) {
  return render(
    <AreaGroup
      area={{ id: 'a1', name: 'Gebiet 1' }}
      streets={streets}
      allAreaStreets={streets}
      cityId="c1"
      role="mitarbeiter"
      {...props}
    />
  )
}

describe('AreaGroup', () => {
  it('offers "Mehrere wählen" next to "Reihenfolge" inside the opened Gebiet', async () => {
    const user = userEvent.setup()
    const onToggleMultiSelect = vi.fn()
    renderArea({ onToggleMultiSelect })

    await user.click(screen.getByText('Gebiet 1'))
    expect(screen.getByRole('button', { name: /Reihenfolge/ })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Mehrere wählen/ }))
    expect(onToggleMultiSelect).toHaveBeenCalled()
  })

  it('while selecting: "Alle X wählen" for this Gebiet and "Auswahl beenden"', async () => {
    const user = userEvent.setup()
    const onSelectAllInArea = vi.fn()
    const onToggleMultiSelect = vi.fn()
    renderArea({ multiSelectMode: true, onSelectAllInArea, onToggleMultiSelect })

    await user.click(screen.getByText('Gebiet 1'))
    expect(screen.queryByRole('button', { name: /Reihenfolge/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Alle 2 wählen' }))
    expect(onSelectAllInArea).toHaveBeenCalledWith(['s1', 's2'])
    await user.click(screen.getByRole('button', { name: /Auswahl beenden/ }))
    expect(onToggleMultiSelect).toHaveBeenCalled()
  })

  it('shows "Gebiet abwählen" when all streets are selected', async () => {
    const user = userEvent.setup()
    const onDeselectAllInArea = vi.fn()
    renderArea({ multiSelectMode: true, selectedStreetIds: new Set(['s1', 's2']), onDeselectAllInArea })
    await user.click(screen.getByText('Gebiet 1'))
    await user.click(screen.getByRole('button', { name: 'Gebiet abwählen' }))
    expect(onDeselectAllInArea).toHaveBeenCalledWith(['s1', 's2'])
  })

  it('shows "Zurücknehmen (n)" in the header only when a new round can be undone', async () => {
    const user = userEvent.setup()
    const onUndoRound = vi.fn()
    const { unmount } = renderArea({ undoCount: 0, onUndoRound })
    expect(screen.queryByRole('button', { name: /Zurücknehmen/ })).not.toBeInTheDocument()
    unmount()

    renderArea({ undoCount: 2, onUndoRound })
    await user.click(screen.getByRole('button', { name: 'Zurücknehmen (2)' }))
    expect(onUndoRound).toHaveBeenCalled()
    // Header click must not toggle the Gebiet open
    expect(screen.queryByText('Amselweg')).not.toBeInTheDocument()
  })
})
