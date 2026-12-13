import { useState } from "react";
import StreetRow from "./StreetRow";
import StreetManager from "./StreetManager";
import "../styles/areagroup.css";

type UserRole = "admin" | "mitarbeiter" | null;

import type { Street } from "../types/street";

type AreaGroupProps = {
  area: any;
  streets: Street[];
  allAreaStreets: Street[];
  cityId: string;
  onStreetAdded?: () => void;
  onMoveStreet?: (streetId: string, direction: "up" | "down", areaStreets: any[]) => void;
  role: UserRole;
  // Multi-select props
  multiSelectMode?: boolean;
  selectedStreetIds?: Set<string>;
  onToggleStreetSelection?: (streetId: string) => void;
  onSelectAllInArea?: (streetIds: string[]) => void;
  onDeselectAllInArea?: (streetIds: string[]) => void;
  // "Neue Runde" for the whole Gebiet
  doneCount?: number;
  onNewRound?: () => void;
  // Undo an accidental "Neue Runde" for the whole Gebiet
  undoCount?: number;
  onUndoRound?: () => void;
  // Start / end multi-select from inside the Gebiet (no scrolling back up)
  onToggleMultiSelect?: () => void;
};


// Component to display areas with streets
export default function AreaGroup({
  area,
  streets,
  allAreaStreets,
  cityId,
  onStreetAdded,
  onMoveStreet,
  role,
  multiSelectMode = false,
  selectedStreetIds = new Set(),
  onToggleStreetSelection,
  onSelectAllInArea,
  onDeselectAllInArea,
  doneCount = 0,
  onNewRound,
  undoCount = 0,
  onUndoRound,
  onToggleMultiSelect,
}: AreaGroupProps) {
  const [open, setOpen] = useState(false);
  const [showStreetManager, setShowStreetManager] = useState(false);
  const [reorderMode, setReorderMode] = useState(false);

  // Check if all streets in this area are selected
  const allSelected = streets.length > 0 && streets.every(s => selectedStreetIds.has(s.id));
  const someSelected = streets.some(s => selectedStreetIds.has(s.id));

  // Handle area checkbox click
  const handleAreaCheckboxClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (allSelected) {
      onDeselectAllInArea?.(streets.map(s => s.id));
    } else {
      onSelectAllInArea?.(streets.map(s => s.id));
    }
  };

  // Handle street row click in multi-select mode
  const handleStreetClick = (streetId: string) => {
    if (multiSelectMode) {
      onToggleStreetSelection?.(streetId);
    }
  };

  // Toggle area open/close
  return (
    <div className={`area-group ${multiSelectMode ? 'multi-select-mode' : ''}`}>
      <div className="area-header" onClick={() => setOpen((o) => !o)}>
        {/* Area selection checkbox in multi-select mode */}
        {multiSelectMode && (
          <div 
            className={`area-checkbox ${allSelected ? 'checked' : someSelected ? 'partial' : ''}`}
            onClick={handleAreaCheckboxClick}
          >
            {allSelected ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3">
                <polyline points="20 6 9 17 4 12" />
              </svg>
            ) : someSelected ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3">
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
            ) : null}
          </div>
        )}
        <div className="area-title">
          <svg
            className={`chevron ${open ? "open" : ""}`}
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <polyline points="6 9 12 15 18 9" />
          </svg>
          <h3>{area.name}</h3>
        </div>
        {role && onNewRound && doneCount > 0 && !multiSelectMode && (
          <button
            className="area-new-round-btn"
            onClick={(e) => {
              e.stopPropagation();
              onNewRound();
            }}
            title="Alle erledigten Straßen dieses Gebiets wieder auf offen setzen"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M23 4v6h-6" />
              <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
            </svg>
            Neue Runde ({doneCount})
          </button>
        )}
        {role && onUndoRound && undoCount > 0 && !multiSelectMode && (
          <button
            className="area-new-round-btn area-undo-round-btn"
            onClick={(e) => {
              e.stopPropagation();
              onUndoRound();
            }}
            title="Versehentlich gestartete neue Runde für dieses Gebiet zurücknehmen"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M3 7v6h6" />
              <path d="M21 17a9 9 0 0 0-15-6.7L3 13" />
            </svg>
            Zurücknehmen ({undoCount})
          </button>
        )}
        <span className="street-count">
          {multiSelectMode && someSelected && (
            <span className="selected-count">{streets.filter(s => selectedStreetIds.has(s.id)).length}/</span>
          )}
          {streets.length} Straße(n)
        </span>
      </div>

      {open && (
        <div className="area-content">
          {streets.length === 0 ? (
            <div className="empty-area-state">
              <svg
                className="empty-icon"
                width="48"
                height="48"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
              >
                <path d="M3 21h18" />
                <path d="M9 8h1" />
                <path d="M9 12h1" />
                <path d="M9 16h1" />
                <path d="M14 8h1" />
                <path d="M14 12h1" />
                <path d="M14 16h1" />
                <path d="M5 21V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16" />
              </svg>
              <p className="empty-message">Keine Straßen in diesem Gebiet</p>
              {role === "admin" && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowStreetManager(true);
                  }}
                  className="add-first-street-btn"
                >
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  >
                    <line x1="12" y1="5" x2="12" y2="19" />
                    <line x1="5" y1="12" x2="19" y2="12" />
                  </svg>
                  Straßen verwalten
                </button>
              )}
            </div>
          ) : (
            <>
              <div className="area-actions">
                {/* Multi-select right here, so nobody has to scroll back up */}
                {role && onToggleMultiSelect && !multiSelectMode && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setReorderMode(false);
                      onToggleMultiSelect();
                    }}
                    className="area-multi-btn"
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <rect x="3" y="3" width="7" height="7" rx="1" />
                      <rect x="14" y="3" width="7" height="7" rx="1" />
                      <rect x="3" y="14" width="7" height="7" rx="1" />
                      <rect x="14" y="14" width="7" height="7" rx="1" />
                    </svg>
                    Mehrere wählen
                  </button>
                )}
                {multiSelectMode && (
                  <>
                    <button
                      onClick={handleAreaCheckboxClick}
                      className="area-multi-btn"
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                      {allSelected ? "Gebiet abwählen" : `Alle ${streets.length} wählen`}
                    </button>
                    {onToggleMultiSelect && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleMultiSelect();
                        }}
                        className="area-multi-btn cancel"
                      >
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <line x1="18" y1="6" x2="6" y2="18" />
                          <line x1="6" y1="6" x2="18" y2="18" />
                        </svg>
                        Auswahl beenden
                      </button>
                    )}
                  </>
                )}
                {/* Reorder button for all users */}
                {streets.length > 1 && !multiSelectMode && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setReorderMode(!reorderMode);
                    }}
                    className={`reorder-mode-btn ${reorderMode ? 'active' : ''}`}
                  >
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                    >
                      <line x1="3" y1="6" x2="21" y2="6" />
                      <line x1="3" y1="12" x2="21" y2="12" />
                      <line x1="3" y1="18" x2="21" y2="18" />
                      <polyline points="7 3 10 6 7 9" />
                      <polyline points="17 15 14 18 17 21" />
                    </svg>
                    {reorderMode ? 'Fertig' : 'Reihenfolge'}
                  </button>
                )}
                {/* Only admin can manage streets */}
                {role === "admin" && !multiSelectMode && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowStreetManager(true);
                    }}
                    className="manage-streets-btn"
                  >
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                    >
                      <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                      <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                    </svg>
                    Straßen verwalten
                  </button>
                )}
              </div>
              <div className="streets-list">
                {streets.map((street, index) => (
                  <div 
                    key={street.id} 
                    className={`street-row-wrapper ${multiSelectMode ? 'selectable' : ''} ${selectedStreetIds.has(street.id) ? 'selected' : ''}`}
                    onClick={() => handleStreetClick(street.id)}
                  >
                    {multiSelectMode && (
                      <div className={`street-checkbox ${selectedStreetIds.has(street.id) ? 'checked' : ''}`}>
                        {selectedStreetIds.has(street.id) && (
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3">
                            <polyline points="20 6 9 17 4 12" />
                          </svg>
                        )}
                      </div>
                    )}
                    <StreetRow 
                      street={street} 
                      role={role}
                      reorderMode={reorderMode && !multiSelectMode}
                      position={index + 1}
                      canMoveUp={index > 0}
                      canMoveDown={index < streets.length - 1}
                      onMoveUp={() => onMoveStreet?.(street.id, "up", allAreaStreets)}
                      onMoveDown={() => onMoveStreet?.(street.id, "down", allAreaStreets)}
                      disabled={multiSelectMode}
                    />
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {showStreetManager && (
        <StreetManager
          streets={streets}
          areaId={area.id}
          cityId={cityId}
          onClose={() => setShowStreetManager(false)}
          onRefresh={() => {
            onStreetAdded?.();
          }}
        />
      )}
    </div>
  );
}