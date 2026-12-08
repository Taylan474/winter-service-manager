import { useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import { loadTeam, saveTeam } from "../lib/team-memory";
import "../styles/team-completion-modal.css";

interface TeamPickerModalProps {
  date: string; // YYYY-MM-DD
  currentUserId: string;
  onClose: () => void;
  onSaved: (userIds: string[]) => void;
}

// Pick "who am I working with today". Used by the one-tap "Abhaken" button,
// so the team does not have to be chosen again for every street.
export default function TeamPickerModal({ date, currentUserId, onClose, onSaved }: TeamPickerModalProps) {
  const [users, setUsers] = useState<{ id: string; name: string }[]>([]);
  const [selected, setSelected] = useState<string[]>(() => loadTeam(date, currentUserId));
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    supabase
      .from("users")
      .select("id, name")
      .neq("role", "gast")
      .order("name")
      .then(({ data }) => {
        setUsers(data ?? []);
        setIsLoading(false);
      });
  }, []);

  const toggle = (id: string) => {
    if (id === currentUserId) return;
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const save = () => {
    saveTeam(date, selected);
    onSaved(selected);
  };

  return (
    <div className="team-modal-overlay" onClick={onClose}>
      <div className="team-modal" onClick={(e) => e.stopPropagation()}>
        <div className="team-modal-header">
          <h3>Mein Team heute</h3>
          <button className="close-btn" onClick={onClose} type="button" aria-label="Schließen">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        <div className="team-modal-body">
          <div className="section">
            <div className="section-header">
              <h4>Wer ist mit dir unterwegs?</h4>
              <div className="quick-actions">
                <button type="button" className="quick-action-btn" onClick={() => setSelected([currentUserId])}>
                  Nur ich
                </button>
              </div>
            </div>
            {isLoading ? (
              <div className="loading-users">Lade Mitarbeiter...</div>
            ) : (
              <div className="users-grid">
                {users.map((u) => (
                  <label
                    key={u.id}
                    className={`user-chip ${selected.includes(u.id) ? "selected" : ""} ${u.id === currentUserId ? "current-user" : ""}`}
                  >
                    <input
                      type="checkbox"
                      checked={selected.includes(u.id)}
                      onChange={() => toggle(u.id)}
                      disabled={u.id === currentUserId}
                    />
                    <span className="user-name">
                      {u.name}
                      {u.id === currentUserId && " (Du)"}
                    </span>
                  </label>
                ))}
              </div>
            )}
          </div>
          <div className="summary-info">
            <p>Beim Abhaken wird dieses Team für heute automatisch eingetragen.</p>
          </div>
        </div>

        <div className="team-modal-footer">
          <button type="button" className="cancel-btn" onClick={onClose}>
            Abbrechen
          </button>
          <button type="button" className="submit-btn" onClick={save}>
            Speichern
          </button>
        </div>
      </div>
    </div>
  );
}
