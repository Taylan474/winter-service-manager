import { useState, useMemo } from "react";
import { supabase } from "../lib/supabase";
import { formatTimestamp } from "../lib/locale-config";
import { FEATURE_FLAGS } from "../lib/company-config";
import ConfirmModal from "./ConfirmModal";
import TeamCompletionModal from "./TeamCompletionModal";
import "../styles/streetrow.css";
import { toLocalDateString } from "../lib/date-utils";
import { safeWrite } from "../lib/safe-write";
import { quickMarkDone, startNewRounds, undoNewRound } from "../lib/street-status";
import { notify } from "../lib/notify";
import { loadTeam } from "../lib/team-memory";
import { useStreetDay, DEFAULT_DAY_STATUS } from "../lib/street-day";

type StreetStatus = "offen" | "auf_dem_weg" | "erledigt";
type UserRole = "admin" | "mitarbeiter" | null;

interface StreetRowProps {
  street: {
    id: string;
    name: string;
    isBG?: boolean;
  };
  role: UserRole;
  reorderMode?: boolean;
  position?: number;
  canMoveUp?: boolean;
  canMoveDown?: boolean;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  disabled?: boolean; // When true, status changes are disabled (e.g., in multi-select mode)
}

// Component to display individual streets in the list and change their status
// Supports multiple rounds per day (when it snows multiple times).
// Data (status, history, users) comes from the page via StreetDayContext:
// one request + one realtime channel for all rows instead of one per row.
export default function StreetRow({ 
  street, 
  role, 
  reorderMode,
  position,
  canMoveUp,
  canMoveDown,
  onMoveUp,
  onMoveDown,
  disabled = false
}: StreetRowProps) {
  const day = useStreetDay();
  const { dateString, currentUserId, users } = day;
  const row = day.statuses.get(street.id) ?? DEFAULT_DAY_STATUS;
  // Not loaded yet -> "Lädt..."; no row in the DB -> "offen" (rows are created on the first change)
  const status: StreetStatus | null = day.loaded ? row.status : null;
  const assignedUsers = row.assigned_users;
  const startedAt = row.started_at;
  const finishedAt = row.finished_at;
  const currentRound = row.current_round;
  const statusHistory = day.history.get(street.id) ?? [];

  const [showHistory, setShowHistory] = useState(false);
  const [showTeamCompletionModal, setShowTeamCompletionModal] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmNewRound, setConfirmNewRound] = useState(false);
  const [confirmUndoRound, setConfirmUndoRound] = useState(false);

  const canEdit = role !== null && !!currentUserId;
  const patch = (p: Parameters<typeof day.patchStatus>[1]) => day.patchStatus(street.id, p);

  // Derive user names from IDs using useMemo - no flickering!
  const assignedUserNames = useMemo(() => {
    return assignedUsers
      .map(id => users.find(u => u.id === id)?.name)
      .filter(Boolean) as string[];
  }, [assignedUsers, users]);

  // Save street status in the database
  const saveStreetStatus = async (
    newStatus: StreetStatus,
    newAssignedUsers: string[]
  ) => {
    if (!newStatus || !currentUserId) return;

    const now = new Date().toISOString();
    const updateData: any = {
      street_id: street.id,
      date: dateString,
      status: newStatus,
      assigned_users: newAssignedUsers,
      changed_by: currentUserId,
      updated_at: now,
      current_round: currentRound,
    };

    let newStartedAt = startedAt;
    let newFinishedAt = finishedAt;

    if (newStatus === "auf_dem_weg" && status === "offen") {
      updateData.started_at = now;
      newStartedAt = now;
    }
    
    if (newStatus === "erledigt") {
      if (status === "offen") {
        updateData.started_at = now;
        newStartedAt = now;
        
        if (!newAssignedUsers.includes(currentUserId)) {
          updateData.assigned_users = [...newAssignedUsers, currentUserId];
        }
      }
      
      updateData.finished_at = now;
      newFinishedAt = now;
    }
    
    if (newStatus === "offen") {
      updateData.started_at = null;
      updateData.finished_at = null;
      updateData.assigned_users = [];
      newStartedAt = null;
      newFinishedAt = null;
    }

    patch({
      status: newStatus,
      assigned_users: updateData.assigned_users,
      started_at: newStartedAt,
      finished_at: newFinishedAt,
    });

    if (newStatus === "offen") {
      // Back to "offen": remove MY work log for this street/day (confirmed by the user before)
      await safeWrite(`Status von ${street.name}`, () => supabase
        .from("work_logs")
        .delete()
        .eq("street_id", street.id)
        .eq("date", dateString)
        .eq("user_id", currentUserId));
    }

    // Update main status table
    await safeWrite(`Status von ${street.name}`, () => supabase
      .from("daily_street_status")
      .upsert(updateData, { onConflict: "street_id,date" }));

    // Also update/create the current round entry
    const entryData: any = {
      street_id: street.id,
      date: dateString,
      round_number: currentRound,
      status: newStatus,
      assigned_users: updateData.assigned_users ?? newAssignedUsers,
      changed_by: currentUserId,
      updated_at: now,
    };

    if (newStartedAt) entryData.started_at = newStartedAt;
    if (newFinishedAt) entryData.finished_at = newFinishedAt;

    await safeWrite(`Status von ${street.name}`, () => supabase
      .from("street_status_entries")
      .upsert(entryData, { onConflict: "street_id,date,round_number" }));
  };

  // Start new round (when it snows again) - same logic as the Gebiet / map buttons
  const startNewRound = async () => {
    setConfirmNewRound(false);
    if (!canEdit || !currentUserId) return;
    const changed = await startNewRounds([street.id], dateString, currentUserId);
    if (changed.length > 0) {
      patch({
        status: "offen",
        current_round: currentRound + 1,
        started_at: null,
        finished_at: null,
        assigned_users: [],
      });
    }
  };

  // "Neue Runde" by mistake: back to the previous round (only while still "offen")
  const undoRound = async () => {
    setConfirmUndoRound(false);
    if (!canEdit) return;
    const err = await undoNewRound(street.id, dateString);
    if (err) {
      notify(`Rückgängig nicht möglich: ${err}`, "error");
      return;
    }
    const prev = statusHistory.find((e) => e.round_number === currentRound - 1);
    patch({
      status: prev?.status ?? "erledigt",
      started_at: prev?.started_at ?? null,
      finished_at: prev?.finished_at ?? null,
      assigned_users: prev?.assigned_users ?? [],
      current_round: currentRound - 1,
    });
    notify(`Runde ${currentRound} zurückgenommen`, "success");
  };

  // One tap: "erledigt" with today's team, no work log and no popup
  const quickDone = async () => {
    if (!canEdit || !currentUserId) return;
    const teams = await quickMarkDone([street.id], dateString, loadTeam(dateString, currentUserId), currentUserId);
    patch({
      status: "erledigt",
      finished_at: dateString === toLocalDateString(new Date()) ? new Date().toISOString() : null,
      assigned_users: teams.get(street.id) ?? [currentUserId],
    });
  };

  const updateStatus = (newStatus: StreetStatus) => {
    if (!canEdit) return;

    // Going back to "offen" deletes my work time for this street -> ask first
    if (newStatus === "offen" && status !== "offen") {
      setConfirmOpen(true);
      return;
    }

    saveStreetStatus(newStatus, assignedUsers);

    // Show team completion modal when marking as completed
    if (newStatus === "erledigt") {
      setShowTeamCompletionModal(true);
    }
  };

  const toggleUser = (userId: string) => {
    if (!canEdit) return;

    const newAssignedUsers = assignedUsers.includes(userId)
      ? assignedUsers.filter((id) => id !== userId)
      : [...assignedUsers, userId];

    patch({ assigned_users: newAssignedUsers });

    if (status !== null) {
      saveStreetStatus(status, newAssignedUsers);
    }
  };

  // Use the locale-config formatTimestamp for proper timezone handling
  const getFormattedTime = (timestamp: string | null) => {
    return formatTimestamp(timestamp);
  };

  const calculateDuration = () => {
    if (!startedAt || !finishedAt) return null;
    // Use parseTimestamp for proper timezone handling (import it if needed)
    const start = new Date(startedAt.endsWith('Z') || startedAt.includes('+') ? startedAt : startedAt + 'Z');
    const end = new Date(finishedAt.endsWith('Z') || finishedAt.includes('+') ? finishedAt : finishedAt + 'Z');
    let diffMs = end.getTime() - start.getTime();
    // Handle midnight crossover (e.g., 23:55 to 00:25)
    if (diffMs < 0) {
      diffMs += 24 * 60 * 60 * 1000; // Add 24 hours
    }
    const diffMins = Math.floor(diffMs / 60000);
    const hours = Math.floor(diffMins / 60);
    const mins = diffMins % 60;
    return `${hours}h ${mins}min`;
  };

  const getStatusIcon = (status: StreetStatus) => {
    switch (status) {
      case "offen":
        return (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="12" cy="12" r="10" />
          </svg>
        );
      case "auf_dem_weg":
        return (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M1 3h15v13H1z" />
            <path d="M16 8h3l3 3v5h-6V8z" />
            <circle cx="5.5" cy="18.5" r="2.5" />
            <circle cx="18.5" cy="18.5" r="2.5" />
          </svg>
        );
      case "erledigt":
        return (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <polyline points="20 6 9 17 4 12" />
          </svg>
        );
    }
  };

  return (
    <div className={`street-row ${reorderMode ? 'reorder-mode' : ''}`}>
      <div className="street-info">
        {/* Position indicator with reorder controls - only in reorder mode */}
        {reorderMode && position !== undefined && (
          <div className="street-position">
            <button 
              className="pos-arrow" 
              onClick={(e) => { e.stopPropagation(); onMoveUp?.(); }}
              disabled={!canMoveUp}
              aria-label="Nach oben"
            >
              ▲
            </button>
            <span className="pos-number">{position}</span>
            <button 
              className="pos-arrow" 
              onClick={(e) => { e.stopPropagation(); onMoveDown?.(); }}
              disabled={!canMoveDown}
              aria-label="Nach unten"
            >
              ▼
            </button>
          </div>
        )}
        <div className="street-name-container">
          <strong className="street-name">{street.name}</strong>
          {FEATURE_FLAGS.enableBGFilter && street.isBG && <span className="bg-badge">BG</span>}
          {currentRound > 1 && (
            <span className="round-badge">Runde {currentRound}</span>
          )}
        </div>

        {status === null ? (
          <span className="loading">Lädt...</span>
        ) : (
          <div className="status-controls">
            <div className="status-select-wrapper">
              <select
                value={status}
                onChange={(e) => updateStatus(e.target.value as StreetStatus)}
                className={`status-select status-${status} ${!canEdit || disabled ? "disabled" : ""}`}
                disabled={!canEdit || disabled}
                aria-label={`Status von ${street.name}`}
              >
                <option value="offen">Offen</option>
                <option value="auf_dem_weg">Auf dem Weg</option>
                {/* Choosing it opens the time entry; once done it is just "Erledigt" */}
                <option value="erledigt">{status === "erledigt" ? "Erledigt" : "Erledigt + Zeit"}</option>
              </select>
              <div className="status-icon">{getStatusIcon(status)}</div>
            </div>
            
            {/* One-tap done (no time, no popup) */}
            {status !== "erledigt" && canEdit && !disabled && (
              <button
                className="quick-done-btn"
                onClick={quickDone}
                title="Als erledigt markieren, ohne Arbeitszeit (Team von heute). Stunden später unter „Meine Stunden“ eintragen."
                aria-label="Erledigt ohne Zeit"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
                <span className="quick-done-label">
                  Erledigt
                  <small>ohne Zeit</small>
                </span>
              </button>
            )}

            {/* Button for new round when status is done */}
            {status === "erledigt" && canEdit && !disabled && (
              <button 
                className="new-round-btn"
                onClick={() => setConfirmNewRound(true)}
                title="Neue Runde starten (z.B. wenn es nochmal schneit)"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M23 4v6h-6" />
                  <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
                </svg>
                Neue Runde
              </button>
            )}

            {/* Undo an accidental "Neue Runde" (new round not worked on yet) */}
            {status === "offen" && currentRound > 1 && canEdit && !disabled && (
              <button
                className="undo-round-btn"
                onClick={() => setConfirmUndoRound(true)}
                title={`Neue Runde rückgängig machen – zurück zu Runde ${currentRound - 1}`}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M3 7v6h6" />
                  <path d="M21 17a9 9 0 0 0-15-6.7L3 13" />
                </svg>
                Runde zurücknehmen
              </button>
            )}
          </div>
        )}
      </div>

      {/* Time display */}
      {(startedAt || finishedAt || assignedUserNames.length > 0) && (
        <div className="time-tracking-info">
          {startedAt && (
            <span className="time-badge">
              🕐 Start: {getFormattedTime(startedAt)}
            </span>
          )}
          {finishedAt && (
            <span className="time-badge">
              ✅ Fertig: {getFormattedTime(finishedAt)}
            </span>
          )}
          {startedAt && finishedAt && (
            <span className="time-badge duration">
              ⏱️ Dauer: {calculateDuration()}
            </span>
          )}
          {assignedUserNames.length > 0 && (
            <span className="time-badge user-badge">
              👤 {assignedUserNames.join(", ")}
            </span>
          )}
        </div>
      )}

      {/* History toggle - show if there are completed rounds */}
      {statusHistory.filter(e => e.status === "erledigt").length > 0 && (
        <button 
          className="history-toggle-btn"
          onClick={() => setShowHistory(!showHistory)}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="12" cy="12" r="10" />
            <polyline points="12 6 12 12 16 14" />
          </svg>
          {statusHistory.filter(e => e.status === "erledigt").length} abgeschlossene Runde(n)
          <svg 
            width="14" 
            height="14" 
            viewBox="0 0 24 24" 
            fill="none" 
            stroke="currentColor" 
            strokeWidth="2"
            style={{ transform: showHistory ? "rotate(180deg)" : "rotate(0deg)", transition: "transform 0.2s" }}
          >
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </button>
      )}

      {/* History list */}
      {showHistory && statusHistory.length > 0 && (
        <div className="status-history">
          {statusHistory
            .filter(entry => entry.status === "erledigt")
            .map((entry) => {
              const entryUserNames = entry.assigned_users
                .map(id => users.find(u => u.id === id)?.name)
                .filter(Boolean);
              
              return (
                <div key={entry.id} className="history-entry">
                  <span className="history-round">Runde {entry.round_number}</span>
                  <span className="history-time">
                    {formatTimestamp(entry.started_at)} - {formatTimestamp(entry.finished_at)}
                  </span>
                  {entryUserNames.length > 0 && (
                    <span className="history-users">
                      👤 {entryUserNames.join(", ")}
                    </span>
                  )}
                </div>
              );
            })}
        </div>
      )}

      {status === "auf_dem_weg" && (
        <div className="users-assignment">
          <div className="users-header">
            <h5>Mitarbeiter zuweisen:</h5>
            <span className="assigned-count">
              {assignedUsers.length} von {users.length} ausgewählt
            </span>
          </div>
          <div className="users-list">
            {users.map((user) => (
              <label key={user.id} className={`user-checkbox ${!canEdit ? "disabled" : ""}`}>
                <input
                  type="checkbox"
                  checked={assignedUsers.includes(user.id)}
                  onChange={() => toggleUser(user.id)}
                  disabled={!canEdit}
                />
                <span className="user-name">{user.name}</span>
                {assignedUsers.includes(user.id) && (
                  <svg className="check-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                )}
              </label>
            ))}
          </div>
        </div>
      )}

      {confirmOpen && (
        <ConfirmModal
          title="Wieder auf offen setzen?"
          message={`„${street.name}“ wird wieder auf offen gesetzt.\n\nDeine eingetragene Arbeitszeit für diese Straße an diesem Tag wird dabei gelöscht.`}
          confirmText="Auf offen setzen"
          cancelText="Abbrechen"
          danger
          onConfirm={() => {
            setConfirmOpen(false);
            saveStreetStatus("offen", assignedUsers);
          }}
          onCancel={() => setConfirmOpen(false)}
        />
      )}

      {confirmUndoRound && (
        <ConfirmModal
          title="Neue Runde rückgängig machen?"
          message={`„${street.name}“ geht zurück zu Runde ${currentRound - 1} – mit dem Status, den Zeiten und dem Team von vorher. Runde ${currentRound} wird gelöscht.`}
          confirmText="Rückgängig machen"
          onConfirm={undoRound}
          onCancel={() => setConfirmUndoRound(false)}
        />
      )}

      {confirmNewRound && (
        <ConfirmModal
          title="Neue Runde starten?"
          message={`„${street.name}“ wird wieder auf offen gesetzt (z.B. weil es nochmal geschneit hat). Die bisherige Runde und Arbeitszeit bleiben erhalten.`}
          confirmText="Neue Runde"
          onConfirm={startNewRound}
          onCancel={() => setConfirmNewRound(false)}
        />
      )}

      {showTeamCompletionModal && currentUserId && (
        <TeamCompletionModal
          streets={[{ id: street.id, name: street.name }]}
          date={dateString}
          currentUserId={currentUserId}
          preSelectedUsers={assignedUsers}
          closeLabel="Ohne Arbeitszeit schließen"
          onClose={() => setShowTeamCompletionModal(false)}
          onSuccess={async (streetTimes) => {
            setShowTeamCompletionModal(false);
            
            // Get times for this street
            const times = streetTimes.get(street.id);
            if (!times) return;
            
            // Convert HH:MM to full timestamp using the selected date
            const startTimestamp = new Date(`${dateString}T${times.startTime}:00`).toISOString();
            const endTimestamp = new Date(`${dateString}T${times.endTime}:00`).toISOString();
            
            // Update local state immediately
            patch({ started_at: startTimestamp, finished_at: endTimestamp });
            
            // Update database
            await safeWrite(`Status von ${street.name}`, () => supabase
              .from("daily_street_status")
              .update({
                started_at: startTimestamp,
                finished_at: endTimestamp,
              })
              .eq("street_id", street.id)
              .eq("date", dateString));
            
            await safeWrite(`Status von ${street.name}`, () => supabase
              .from("street_status_entries")
              .update({
                started_at: startTimestamp,
                finished_at: endTimestamp,
              })
              .eq("street_id", street.id)
              .eq("date", dateString)
              .eq("round_number", currentRound));
          }}
        />
      )}
    </div>
  );
}