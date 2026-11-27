import { ACTIVITIES, sortActivities, type Activity } from "../lib/activities";
import "../styles/activity-picker.css";

interface ActivityPickerProps {
  value: Activity[];
  onChange: (value: Activity[]) => void;
  compact?: boolean;
}

// Large touch-friendly toggle buttons for Schnee / Salz / Splitt.
// Multiple selection allowed (e.g. snow cleared and salt spread).
export default function ActivityPicker({ value, onChange, compact = false }: ActivityPickerProps) {
  const toggle = (id: Activity) => {
    const next = value.includes(id) ? value.filter((a) => a !== id) : [...value, id];
    onChange(sortActivities(next));
  };

  return (
    <div className={`activity-picker ${compact ? "compact" : ""}`} role="group" aria-label="Tätigkeit">
      {ACTIVITIES.map((a) => {
        const active = value.includes(a.id);
        return (
          <button
            key={a.id}
            type="button"
            className={`activity-btn ${active ? "active" : ""}`}
            style={{ ["--activity-color" as string]: a.color }}
            aria-pressed={active}
            onClick={() => toggle(a.id)}
          >
            <span className="activity-icon" aria-hidden="true">{a.icon}</span>
            <span className="activity-label">{a.label}</span>
          </button>
        );
      })}
    </div>
  );
}

// Small read-only badges for lists
export function ActivityBadges({ activities }: { activities?: string[] | null }) {
  if (!activities || activities.length === 0) return null;
  return (
    <span className="activity-badges">
      {sortActivities(activities).map((id) => {
        const a = ACTIVITIES.find((x) => x.id === id);
        if (!a) return null;
        return (
          <span
            key={id}
            className="activity-badge"
            style={{ ["--activity-color" as string]: a.color }}
            title={a.label}
          >
            <span aria-hidden="true">{a.icon}</span> {a.label}
          </span>
        );
      })}
    </span>
  );
}
