import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { MapContainer, TileLayer, Marker, Circle, CircleMarker, Tooltip, useMapEvents } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { supabase } from "../lib/supabase";
import {
  markStreetsDone,
  quickMarkDone,
  resetStreetToOpen,
  undoNewRound,
  undoNewRounds,
  startNewRounds,
  toDateString,
  type StreetStatus,
} from "../lib/street-status";
import { loadTeam } from "../lib/team-memory";
import TeamCompletionModal from "../components/TeamCompletionModal";
import TeamPickerModal from "../components/TeamPickerModal";
import BatchStartModal from "../components/BatchStartModal";
import ConfirmModal from "../components/ConfirmModal";
import "../styles/mapview.css";

type UserRole = "admin" | "mitarbeiter" | null;

interface MapViewProps {
  role: UserRole;
  user: { id: string };
}

interface MapCity {
  id: string;
  name: string;
  map_lat: number;
  map_lng: number;
}

interface MapStreet {
  id: string;
  name: string;
  area_id: string | null;
  city_id: string | null;
  lat: number | null;
  lng: number | null;
  map_note: string | null;
}

interface StatusInfo {
  status: StreetStatus;
  assignedUsers: string[];
  currentRound?: number;
}

interface UserPosition {
  lat: number;
  lng: number;
  accuracy: number;
}

interface GeocodeResult {
  display_name: string;
  lat: string;
  lon: string;
}

const STORAGE_KEY_MAP_CITY = "map_last_city";
const LABEL_MIN_ZOOM = 17;

const STATUS_LABELS: Record<StreetStatus, string> = {
  offen: "Offen",
  auf_dem_weg: "Unterwegs",
  erledigt: "Erledigt",
};

// Cache marker icons (one per status/selected/picked combination)
const iconCache = new Map<string, L.DivIcon>();
function pinIcon(status: StreetStatus, selected: boolean, picked = false): L.DivIcon {
  const key = `${status}-${selected}-${picked}`;
  let icon = iconCache.get(key);
  if (!icon) {
    icon = L.divIcon({
      className: "map-pin-wrap",
      html: `<div class="map-pin ${status}${selected ? " selected" : ""}${picked ? " picked" : ""}"><span class="map-pin-dot"></span>${
        picked ? '<span class="map-pin-check">✓</span>' : ""
      }</div>`,
      iconSize: [44, 44],
      iconAnchor: [22, 22],
    });
    iconCache.set(key, icon);
  }
  return icon;
}

// Distance in meters between two coordinates (haversine)
function distanceMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function formatDistance(m: number): string {
  if (m < 1000) return `${Math.round(m / 10) * 10} m`;
  return `${(m / 1000).toFixed(1).replace(".", ",")} km`;
}

// Opens Google Maps navigation (app on Android/iOS if installed, otherwise web)
function routeUrl(lat: number, lng: number): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`;
}

// Handles map taps (placing pins) and zoom tracking (labels)
function MapEvents({
  onMapClick,
  onZoom,
}: {
  onMapClick: (latlng: L.LatLng) => void;
  onZoom: (zoom: number) => void;
}) {
  useMapEvents({
    click(e) {
      onMapClick(e.latlng);
    },
    zoomend(e) {
      onZoom(e.target.getZoom());
    },
  });
  return null;
}

export default function MapView({ role, user }: MapViewProps) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const isAdmin = role === "admin";
  const canChangeStatus = role === "admin" || role === "mitarbeiter";

  const [today] = useState(() => toDateString(new Date()));
  const [map, setMap] = useState<L.Map | null>(null);
  const [zoom, setZoom] = useState(14);

  const [cities, setCities] = useState<MapCity[]>([]);
  const [citiesError, setCitiesError] = useState<string | null>(null);
  const [streets, setStreets] = useState<MapStreet[]>([]);
  const [streetsCityId, setStreetsCityId] = useState<string | null>(null);
  const [areaNames, setAreaNames] = useState<Map<string, string>>(new Map());
  const [statuses, setStatuses] = useState<Map<string, StatusInfo>>(new Map());
  const [userNames, setUserNames] = useState<Map<string, string>>(new Map());

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [placingId, setPlacingId] = useState<string | null>(null);
  const [showUnplaced, setShowUnplaced] = useState(false);
  const [editingNote, setEditingNote] = useState(false);
  const [noteDraft, setNoteDraft] = useState("");
  const [toast, setToast] = useState<string | null>(null);

  const [geoQuery, setGeoQuery] = useState("");
  const [geoResults, setGeoResults] = useState<GeocodeResult[] | null>(null);
  const [geoLoading, setGeoLoading] = useState(false);

  const [userPos, setUserPos] = useState<UserPosition | null>(null);
  const [geoError, setGeoError] = useState<string | null>(null);

  const [showDoneModal, setShowDoneModal] = useState(false);
  const [showStartModal, setShowStartModal] = useState(false);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [confirmResetId, setConfirmResetId] = useState<string | null>(null);

  // Team remembered for today (used by one-tap "Abhaken")
  const [team, setTeam] = useState<string[]>(() => loadTeam(toDateString(new Date()), user.id));
  const [showTeamPicker, setShowTeamPicker] = useState(false);
  const [quickBusy, setQuickBusy] = useState(false);

  // Multi-select: tap several pins, then one action for all of them
  const [multiMode, setMultiMode] = useState(false);
  const [confirmUndoRoundId, setConfirmUndoRoundId] = useState<string | null>(null);
  const [pickedIds, setPickedIds] = useState<Set<string>>(new Set());
  const [batchModal, setBatchModal] = useState<"done" | "start" | null>(null);

  // "Neue Runde" for the whole city or one Gebiet
  const [showRoundSheet, setShowRoundSheet] = useState(false);
  // Undo "Neue Runde" for the whole city / one Gebiet / the selection
  const [showUndoSheet, setShowUndoSheet] = useState(false);
  const [confirmUndo, setConfirmUndo] = useState<{ label: string; ids: string[] } | null>(null);
  const [confirmRound, setConfirmRound] = useState<{ label: string; ids: string[] } | null>(null);

  const fittedCityRef = useRef<string | null>(null);

  const cityId = searchParams.get("stadt");
  const city = useMemo(() => cities.find((c) => c.id === cityId) ?? null, [cities, cityId]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2200);
  }, []);

  // ---- Load user names (to show who is on the way / who finished) ----
  useEffect(() => {
    supabase
      .from("users")
      .select("id, name")
      .then(({ data }) => {
        setUserNames(new Map((data ?? []).map((u) => [u.id, (u.name ?? "").trim()])));
      });
  }, []);

  // ---- Load cities that are enabled for the map ----
  useEffect(() => {
    const load = async () => {
      const { data, error } = await supabase
        .from("cities")
        .select("id, name, map_lat, map_lng")
        .not("map_lat", "is", null)
        .order("name");
      if (error) {
        console.error("Map cities error:", error);
        setCitiesError(
          "Karte konnte nicht geladen werden. Wurde die Migration 002_map_view.sql in Supabase ausgeführt?"
        );
        return;
      }
      const list = (data ?? []).map((c) => ({ ...c, name: c.name.trim() })) as MapCity[];
      setCities(list);
      if (list.length === 0) {
        setCitiesError("Keine Stadt für die Karte freigeschaltet.");
      }
    };
    load();
  }, []);

  // Pick a city if none (or an unknown one) is in the URL
  useEffect(() => {
    if (cities.length === 0) return;
    if (cityId && cities.some((c) => c.id === cityId)) {
      localStorage.setItem(STORAGE_KEY_MAP_CITY, cityId);
      return;
    }
    const last = localStorage.getItem(STORAGE_KEY_MAP_CITY);
    const fallback = cities.find((c) => c.id === last) ?? cities[0];
    setSearchParams({ stadt: fallback.id }, { replace: true });
  }, [cities, cityId, setSearchParams]);

  // ---- Load streets (Orte) of the selected city ----
  useEffect(() => {
    if (!city) return;
    let cancelled = false;
    const load = async () => {
      const { data: areas } = await supabase.from("areas").select("id, name").eq("city_id", city.id);
      const areaIds = (areas ?? []).map((a) => a.id);
      let query = supabase.from("streets").select("id, name, area_id, city_id, lat, lng, map_note");
      query = areaIds.length > 0
        ? query.or(`city_id.eq.${city.id},area_id.in.(${areaIds.join(",")})`)
        : query.eq("city_id", city.id);
      const { data, error } = await query.order("name");
      if (cancelled) return;
      if (error) {
        console.error("Map streets error:", error);
        showToast("Orte konnten nicht geladen werden");
        return;
      }
      setAreaNames(new Map((areas ?? []).map((a) => [a.id, (a.name ?? "").trim()])));
      setStreets((data ?? []) as MapStreet[]);
      setStreetsCityId(city.id);
    };
    setSelectedId(null);
    setPlacingId(null);
    setShowUnplaced(false);
    setMultiMode(false);
    setPickedIds(new Set());
    load();
    return () => {
      cancelled = true;
    };
  }, [city, showToast]);

  // ---- Status for today + realtime updates ----
  const fetchStatuses = useCallback(async () => {
    const { data } = await supabase
      .from("daily_street_status")
      .select("street_id, status, assigned_users, current_round")
      .eq("date", today);
    const next = new Map<string, StatusInfo>();
    (data ?? []).forEach((row) => {
      next.set(row.street_id, {
        status: row.status as StreetStatus,
        assignedUsers: row.assigned_users ?? [],
        currentRound: row.current_round ?? 1,
      });
    });
    setStatuses(next);
  }, [today]);

  useEffect(() => {
    fetchStatuses();

    const channel = supabase
      .channel(`map-status-${today}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "daily_street_status", filter: `date=eq.${today}` },
        (payload) => {
          const row = payload.new as { street_id?: string; status?: StreetStatus; assigned_users?: string[]; current_round?: number };
          if (!row?.street_id || !row.status) {
            fetchStatuses();
            return;
          }
          setStatuses((prev) =>
            new Map(prev).set(row.street_id!, {
              status: row.status!,
              assignedUsers: row.assigned_users ?? [],
              currentRound: row.current_round ?? 1,
            })
          );
        }
      )
      .subscribe();

    // Phones suspend tabs: refresh when the app comes back to the foreground
    const onVisible = () => {
      if (document.visibilityState === "visible") fetchStatuses();
    };
    document.addEventListener("visibilitychange", onVisible);

    // Fallback in case the realtime connection drops silently (bad mobile signal)
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") fetchStatuses();
    }, 30000);

    return () => {
      supabase.removeChannel(channel);
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(interval);
    };
  }, [today, fetchStatuses]);

  // ---- Live location of this device ----
  useEffect(() => {
    if (!("geolocation" in navigator)) {
      setGeoError("Standort wird von diesem Gerät nicht unterstützt");
      return;
    }
    if (!window.isSecureContext) {
      setGeoError("Standort geht nur über HTTPS");
      return;
    }
    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        setGeoError(null);
        setUserPos({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy });
      },
      (err) => {
        setGeoError(err.code === err.PERMISSION_DENIED ? "Standortzugriff nicht erlaubt" : "Standort nicht verfügbar");
      },
      { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 }
    );
    return () => navigator.geolocation.clearWatch(watchId);
  }, []);

  // ---- Derived data ----
  const placed = useMemo(
    () => streets.filter((s): s is MapStreet & { lat: number; lng: number } => s.lat != null && s.lng != null),
    [streets]
  );
  const unplaced = useMemo(() => streets.filter((s) => s.lat == null || s.lng == null), [streets]);

  const statusOf = useCallback(
    (id: string): StreetStatus => statuses.get(id)?.status ?? "offen",
    [statuses]
  );

  // First names of the users assigned to a place (e.g. "Ahmet, Cengiz")
  const assignedNames = useCallback(
    (id: string): string => {
      const ids = statuses.get(id)?.assignedUsers ?? [];
      return ids
        .map((uid) => (uid === user.id ? "Du" : (userNames.get(uid) ?? "").split(" ")[0]))
        .filter(Boolean)
        .join(", ");
    },
    [statuses, userNames, user.id]
  );

  const counts = useMemo(() => {
    const c = { offen: 0, auf_dem_weg: 0, erledigt: 0 };
    placed.forEach((s) => c[statusOf(s.id)]++);
    return c;
  }, [placed, statusOf]);

  const teamLabel = useMemo(
    () => team.map((uid) => (uid === user.id ? "Du" : (userNames.get(uid) ?? "").split(" ")[0])).filter(Boolean).join(", "),
    [team, userNames, user.id]
  );

  // Done streets (incl. those without a map point) for "Neue Runde": whole city + per Gebiet
  const roundGroups = useMemo(() => {
    const done = streets.filter((s) => statusOf(s.id) === "erledigt");
    const byArea = new Map<string, string[]>();
    done.forEach((s) => {
      const key = s.area_id ?? "";
      byArea.set(key, [...(byArea.get(key) ?? []), s.id]);
    });
    const areas = Array.from(byArea.entries())
      .map(([areaId, ids]) => ({ label: areaNames.get(areaId) || "Ohne Gebiet", ids }))
      .sort((a, b) => a.label.localeCompare(b.label, "de"));
    return { all: done.map((s) => s.id), areas };
  }, [streets, statusOf, areaNames]);

  // Streets whose new round can be undone (round > 1, still "offen"): whole city + per Gebiet
  const isUndoable = useCallback(
    (id: string) => statusOf(id) === "offen" && (statuses.get(id)?.currentRound ?? 1) > 1,
    [statusOf, statuses]
  );
  const undoGroups = useMemo(() => {
    const list = streets.filter((s) => isUndoable(s.id));
    const byArea = new Map<string, string[]>();
    list.forEach((s) => {
      const key = s.area_id ?? "";
      byArea.set(key, [...(byArea.get(key) ?? []), s.id]);
    });
    const areas = Array.from(byArea.entries())
      .map(([areaId, ids]) => ({ label: areaNames.get(areaId) || "Ohne Gebiet", ids }))
      .sort((a, b) => a.label.localeCompare(b.label, "de"));
    return { all: list.map((s) => s.id), areas };
  }, [streets, isUndoable, areaNames]);

  const selected = streets.find((s) => s.id === selectedId) ?? null;
  const placingStreet = streets.find((s) => s.id === placingId) ?? null;

  // Fit map to the city's points once per city
  useEffect(() => {
    if (!map || !city || streetsCityId !== city.id) return;
    if (fittedCityRef.current === city.id) return;
    fittedCityRef.current = city.id;
    if (placed.length >= 2) {
      map.fitBounds(L.latLngBounds(placed.map((s) => [s.lat, s.lng] as [number, number])), {
        padding: [60, 60],
        maxZoom: 17,
      });
    } else if (placed.length === 1) {
      map.setView([placed[0].lat, placed[0].lng], 17);
    } else {
      map.setView([city.map_lat, city.map_lng], 14);
    }
  }, [map, city, streetsCityId, placed]);

  // ---- Actions ----
  const selectStreet = (s: MapStreet) => {
    setSelectedId(s.id);
    setEditingNote(false);
    if (map && s.lat != null && s.lng != null) {
      map.panTo([s.lat, s.lng], { animate: true });
    }
  };

  const flyToMe = () => {
    if (!userPos) {
      showToast(geoError ?? "Standort wird gesucht…");
      return;
    }
    map?.flyTo([userPos.lat, userPos.lng], Math.max(map.getZoom(), 17));
  };

  const goToNearestOpen = () => {
    // Only places nobody is on the way to - avoids two teams driving to the same place
    const open = placed.filter((s) => statusOf(s.id) === "offen");
    if (open.length === 0) {
      showToast(counts.auf_dem_weg > 0 ? "Keine freien Orte – Rest ist schon unterwegs" : "Alles erledigt 🎉");
      return;
    }
    let target = open[0];
    if (userPos) {
      target = open.reduce((best, s) => (distanceMeters(userPos, s) < distanceMeters(userPos, best) ? s : best), open[0]);
    }
    setSelectedId(target.id);
    setEditingNote(false);
    map?.flyTo([target.lat, target.lng], Math.max(map.getZoom(), 17));
  };

  const savePosition = async (streetId: string, lat: number, lng: number) => {
    const { error } = await supabase.from("streets").update({ lat, lng }).eq("id", streetId);
    if (error) {
      showToast("Fehler beim Speichern: " + error.message);
      return;
    }
    setStreets((prev) => prev.map((s) => (s.id === streetId ? { ...s, lat, lng } : s)));
    setPlacingId(null);
    setGeoResults(null);
    setSelectedId(streetId);
    showToast("Punkt gespeichert");
  };

  // Admin: remove the point from the map (place goes back to "ohne Punkt")
  const removePosition = async (streetId: string) => {
    setConfirmRemoveId(null);
    const { error } = await supabase.from("streets").update({ lat: null, lng: null }).eq("id", streetId);
    if (error) {
      showToast("Fehler beim Entfernen: " + error.message);
      return;
    }
    setStreets((prev) => prev.map((s) => (s.id === streetId ? { ...s, lat: null, lng: null } : s)));
    setSelectedId(null);
    showToast("Punkt entfernt");
  };

  // "Neue Runde" by mistake: back to the previous round (DB function, migration 006)
  const undoRound = async (streetId: string) => {
    setConfirmUndoRoundId(null);
    const err = await undoNewRound(streetId, today);
    if (err) {
      showToast("Rückgängig nicht möglich: " + err);
      return;
    }
    await fetchStatuses();
    showToast("Neue Runde zurückgenommen");
  };

  // Back to "offen" (e.g. "erledigt" pressed by mistake)
  const resetToOpen = async (streetId: string) => {
    setConfirmResetId(null);
    const ok = await resetStreetToOpen(streetId, today, user.id, isAdmin);
    if (!ok) return;
    setStatuses((prev) => new Map(prev).set(streetId, { status: "offen", assignedUsers: [] }));
    showToast("Zurück auf offen");
  };

  const togglePick = (id: string) =>
    setPickedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const exitMultiMode = () => {
    setMultiMode(false);
    setPickedIds(new Set());
    setBatchModal(null);
  };

  const pickedStreets = streets.filter((s) => pickedIds.has(s.id));

  // Abhaken for all picked pins (today's team, no work logs)
  const quickDonePicked = async () => {
    if (quickBusy || pickedIds.size === 0) return;
    setQuickBusy(true);
    const ids = Array.from(pickedIds).filter((id) => statusOf(id) !== "erledigt");
    if (ids.length === 0) {
      showToast("Alle ausgewählten Orte sind schon erledigt");
      return;
    }
    const teams = await quickMarkDone(ids, today, team, user.id);
    setQuickBusy(false);
    setStatuses((prev) => {
      const next = new Map(prev);
      ids.forEach((id) => next.set(id, { status: "erledigt", assignedUsers: teams.get(id) ?? team }));
      return next;
    });
    exitMultiMode();
    showToast(`✓ ${ids.length} Ort(e) als erledigt markiert`);
  };

  const handleMapClick = (latlng: L.LatLng) => {
    if (multiMode) return; // taps next to a pin must not lose the selection
    if (placingId) {
      savePosition(placingId, latlng.lat, latlng.lng);
      return;
    }
    // Tap on empty map closes the detail sheet
    setSelectedId(null);
  };

  const startPlacing = (s: MapStreet) => {
    setPlacingId(s.id);
    setSelectedId(null);
    setShowUnplaced(false);
    setGeoResults(null);
    setGeoQuery(s.name);
  };

  const searchAddress = async () => {
    if (!city || !geoQuery.trim()) return;
    setGeoLoading(true);
    try {
      const q = encodeURIComponent(`${geoQuery.trim()}, ${city.name}`);
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&countrycodes=de&accept-language=de&q=${q}`
      );
      const data = (await res.json()) as GeocodeResult[];
      setGeoResults(data);
    } catch {
      setGeoResults([]);
    } finally {
      setGeoLoading(false);
    }
  };

  const saveNote = async () => {
    if (!selected) return;
    const note = noteDraft.trim() || null;
    const { error } = await supabase.from("streets").update({ map_note: note }).eq("id", selected.id);
    if (error) {
      showToast("Fehler beim Speichern: " + error.message);
      return;
    }
    setStreets((prev) => prev.map((s) => (s.id === selected.id ? { ...s, map_note: note } : s)));
    setEditingNote(false);
    showToast("Hinweis gespeichert");
  };

  const handleDone = async (
    streetTimes: Map<string, { startTime: string; endTime: string }>,
    userIds: string[]
  ) => {
    setShowDoneModal(false);
    await markStreetsDone(streetTimes, today, userIds, user.id);
    setStatuses((prev) => {
      const next = new Map(prev);
      streetTimes.forEach((_, id) => next.set(id, { status: "erledigt", assignedUsers: userIds }));
      return next;
    });
    showToast("Als erledigt gespeichert");
  };

  // One tap: mark as done with today's team, no work log (hours are entered later)
  const quickDone = async (streetId: string) => {
    if (quickBusy) return;
    setQuickBusy(true);
    const teams = await quickMarkDone([streetId], today, team, user.id);
    setQuickBusy(false);
    setStatuses((prev) => new Map(prev).set(streetId, { status: "erledigt", assignedUsers: teams.get(streetId) ?? team }));
    setSelectedId(null);
    showToast("✓ Erledigt");
  };

  const runNewRound = async (ids: string[]) => {
    setConfirmRound(null);
    setShowRoundSheet(false);
    exitMultiMode();
    const changed = await startNewRounds(ids, today, user.id);
    setStatuses((prev) => {
      const next = new Map(prev);
      changed.forEach((id) =>
        next.set(id, { status: "offen", assignedUsers: [], currentRound: (prev.get(id)?.currentRound ?? 1) + 1 })
      );
      return next;
    });
    showToast(`Neue Runde für ${changed.length} Ort(e)`);
  };

  const runUndoRounds = async (ids: string[]) => {
    setConfirmUndo(null);
    setShowUndoSheet(false);
    exitMultiMode();
    const { undone, failed } = await undoNewRounds(ids, today);
    await fetchStatuses();
    showToast(
      failed > 0
        ? `${undone.length} zurückgenommen, ${failed} nicht möglich`
        : `Neue Runde für ${undone.length} Ort(e) zurückgenommen`
    );
  };

  // ---- Render ----

  const selectedStatus = selected ? statusOf(selected.id) : "offen";
  const selectedDistance =
    selected && userPos && selected.lat != null && selected.lng != null
      ? distanceMeters(userPos, { lat: selected.lat, lng: selected.lng })
      : null;

  return (
    <div className={`map-page ${placingId ? "placing" : ""}`}>
      <MapContainer
        ref={setMap}
        center={[50.3135, 11.9128]}
        zoom={14}
        className="map-container"
        zoomControl={false}
        attributionControl={true}
      >
        <TileLayer
          url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
          maxZoom={19}
        />
        <MapEvents onMapClick={handleMapClick} onZoom={setZoom} />

        {placed.map((s) => (
          <Marker
            key={s.id}
            position={[s.lat, s.lng]}
            icon={pinIcon(statusOf(s.id), !multiMode && s.id === selectedId, multiMode && pickedIds.has(s.id))}
            eventHandlers={{
              click: () => {
                if (placingId) return;
                if (multiMode) togglePick(s.id);
                else selectStreet(s);
              },
            }}
            zIndexOffset={s.id === selectedId ? 1000 : statusOf(s.id) === "erledigt" ? 0 : 500}
          >
            {statusOf(s.id) === "auf_dem_weg" ? (
              // Always visible: who is driving there right now
              <Tooltip permanent direction="top" offset={[0, -14]} className="map-label on-the-way">
                🚗 {assignedNames(s.id) || "Unterwegs"}
                {zoom >= LABEL_MIN_ZOOM && <> · {s.name}</>}
              </Tooltip>
            ) : (
              zoom >= LABEL_MIN_ZOOM && (
                <Tooltip permanent direction="top" offset={[0, -14]} className="map-label">
                  {s.name}
                </Tooltip>
              )
            )}
          </Marker>
        ))}

        {userPos && (
          <>
            {userPos.accuracy < 300 && (
              <Circle
                center={[userPos.lat, userPos.lng]}
                radius={userPos.accuracy}
                pathOptions={{ color: "#3b82f6", weight: 1, fillOpacity: 0.12 }}
                interactive={false}
              />
            )}
            <CircleMarker
              center={[userPos.lat, userPos.lng]}
              radius={8}
              pathOptions={{ color: "#fff", weight: 3, fillColor: "#3b82f6", fillOpacity: 1 }}
              interactive={false}
            />
          </>
        )}
      </MapContainer>

      {/* Top bar */}
      <div className="map-topbar">
        <button className="map-btn map-back-btn" onClick={() => navigate("/")} aria-label="Zurück zur App">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
            <polyline points="15 18 9 12 15 6" />
          </svg>
          <span>Zurück</span>
        </button>
        {cities.length > 1 && (
          <div className="map-city-switch" role="tablist">
            {cities.map((c) => (
              <button
                key={c.id}
                role="tab"
                aria-selected={c.id === cityId}
                className={`map-city-btn ${c.id === cityId ? "active" : ""}`}
                onClick={() => setSearchParams({ stadt: c.id })}
              >
                {c.name}
              </button>
            ))}
          </div>
        )}
        {cities.length === 1 && <div className="map-city-title">{cities[0].name}</div>}
      </div>

      {/* Status summary */}
      {city && !placingId && (
        <div className="map-stats">
          <span className="map-stat offen">{counts.offen} offen</span>
          {counts.auf_dem_weg > 0 && <span className="map-stat auf_dem_weg">{counts.auf_dem_weg} unterwegs</span>}
          <span className="map-stat erledigt">{counts.erledigt} erledigt</span>
          {canChangeStatus && !multiMode && roundGroups.all.length > 0 && (
            <button className="map-stat new-round" onClick={() => { setSelectedId(null); setShowRoundSheet(true); }}>
              ↻ Neue Runde
            </button>
          )}
          {canChangeStatus && !multiMode && undoGroups.all.length > 0 && (
            <button className="map-stat undo-round" onClick={() => { setSelectedId(null); setShowUndoSheet(true); }}>
              ↶ Zurücknehmen ({undoGroups.all.length})
            </button>
          )}
          {isAdmin && unplaced.length > 0 && (
            <button className="map-stat unplaced" onClick={() => setShowUnplaced(true)}>
              {unplaced.length} ohne Punkt
            </button>
          )}
        </div>
      )}

      {citiesError && <div className="map-banner error">{citiesError}</div>}

      {/* Placing mode banner (admin) */}
      {placingStreet && (
        <div className="map-placing">
          <div className="map-placing-title">
            Punkt setzen für <strong>{placingStreet.name}</strong>
          </div>
          <div className="map-placing-hint">Tippe auf die Karte – oder:</div>
          <div className="map-placing-search">
            <input
              type="search"
              value={geoQuery}
              onChange={(e) => setGeoQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && searchAddress()}
              placeholder="Adresse suchen"
              enterKeyHint="search"
            />
            <button className="map-btn" onClick={searchAddress} disabled={geoLoading}>
              {geoLoading ? "…" : "Suchen"}
            </button>
          </div>
          {geoResults && (
            <div className="map-geo-results">
              {geoResults.length === 0 && <div className="map-geo-empty">Nichts gefunden – tippe auf die Karte.</div>}
              {geoResults.map((r, i) => (
                <button
                  key={i}
                  className="map-geo-result"
                  onClick={() => {
                    const lat = parseFloat(r.lat);
                    const lng = parseFloat(r.lon);
                    map?.flyTo([lat, lng], 18);
                    savePosition(placingStreet.id, lat, lng);
                  }}
                >
                  {r.display_name}
                </button>
              ))}
            </div>
          )}
          <div className="map-placing-actions">
            <button
              className="map-btn"
              disabled={!userPos}
              onClick={() => userPos && savePosition(placingStreet.id, userPos.lat, userPos.lng)}
            >
              📍 Meine Position
            </button>
            <button className="map-btn ghost" onClick={() => { setPlacingId(null); setGeoResults(null); }}>
              Abbrechen
            </button>
          </div>
        </div>
      )}

      {/* Floating buttons */}
      {!placingId && !multiMode && (
        <div className={`map-fabs ${selected ? "with-sheet" : ""}`}>
          {canChangeStatus && (
            <button
              className="map-fab"
              onClick={() => {
                setSelectedId(null);
                setShowRoundSheet(false);
                setMultiMode(true);
              }}
              aria-label="Mehrere Orte auswählen"
            >
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="3" y="3" width="7" height="7" rx="1" />
                <rect x="14" y="3" width="7" height="7" rx="1" />
                <rect x="3" y="14" width="7" height="7" rx="1" />
                <polyline points="14 17.5 16.5 20 21 15" />
              </svg>
              <span>Mehrere</span>
            </button>
          )}
          <button className="map-fab" onClick={goToNearestOpen} aria-label="Nächster offener Ort">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <polygon points="3 11 22 2 13 21 11 13 3 11" />
            </svg>
            <span>Nächster</span>
          </button>
          <button
            className={`map-fab ${userPos ? "" : "inactive"}`}
            onClick={flyToMe}
            aria-label="Zu meinem Standort"
            title={geoError ?? "Mein Standort"}
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="3" />
              <line x1="12" y1="2" x2="12" y2="5" />
              <line x1="12" y1="19" x2="12" y2="22" />
              <line x1="2" y1="12" x2="5" y2="12" />
              <line x1="19" y1="12" x2="22" y2="12" />
              <circle cx="12" cy="12" r="7" />
            </svg>
            <span>Ich</span>
          </button>
        </div>
      )}

      {/* Multi-select action bar */}
      {multiMode && (
        <div className="map-multi-bar" role="toolbar" aria-label="Mehrere Orte">
          <div className="map-multi-head">
            <strong>
              {pickedIds.size === 0 ? "Orte auf der Karte antippen" : `${pickedIds.size} ausgewählt`}
            </strong>
            <button className="map-btn ghost" onClick={exitMultiMode}>Auswahl beenden</button>
          </div>
          {pickedIds.size > 0 && (
            <>
              <div className="map-multi-names">{pickedStreets.map((s) => s.name).join(" · ")}</div>
              <div className="map-multi-actions">
                <button className="map-action done" onClick={quickDonePicked} disabled={quickBusy}>
                  ✓ Erledigt (ohne Zeit)
                </button>
                <button className="map-action start" onClick={() => setBatchModal("start")}>
                  Auf dem Weg
                </button>
              </div>
              <div className="map-quick-meta">
                <button className="map-team-btn" onClick={() => setShowTeamPicker(true)}>
                  👥 Team: <strong>{teamLabel || "Du"}</strong> <span>ändern</span>
                </button>
                <button className="map-team-btn" onClick={() => setBatchModal("done")}>
                  ⏱ Erledigt + Zeit
                </button>
              </div>
              {pickedStreets.some((s) => statusOf(s.id) === "erledigt") && (
                <button
                  className="map-btn ghost map-multi-round"
                  onClick={() =>
                    setConfirmRound({
                      label: "der Auswahl",
                      ids: pickedStreets.filter((s) => statusOf(s.id) === "erledigt").map((s) => s.id),
                    })
                  }
                >
                  ↻ Neue Runde für erledigte ({pickedStreets.filter((s) => statusOf(s.id) === "erledigt").length})
                </button>
              )}
              {pickedStreets.some((s) => isUndoable(s.id)) && (
                <button
                  className="map-btn ghost map-multi-round"
                  onClick={() =>
                    setConfirmUndo({
                      label: "der Auswahl",
                      ids: pickedStreets.filter((s) => isUndoable(s.id)).map((s) => s.id),
                    })
                  }
                >
                  ↶ Runde zurücknehmen ({pickedStreets.filter((s) => isUndoable(s.id)).length})
                </button>
              )}
            </>
          )}
        </div>
      )}

      {/* Detail sheet */}
      {selected && !placingId && !multiMode && (
        <div className="map-sheet" role="dialog" aria-label={selected.name}>
          <div className="map-sheet-handle" />
          <div className="map-sheet-header">
            <div>
              <span className={`map-status-pill ${selectedStatus}`}>{STATUS_LABELS[selectedStatus]}</span>
              <h3>{selected.name}</h3>
              <div className="map-sheet-meta">
                {selected.area_id && areaNames.get(selected.area_id)}
                {selectedDistance != null && <> · {formatDistance(selectedDistance)} entfernt</>}
              </div>
            </div>
            <button className="map-sheet-close" onClick={() => setSelectedId(null)} aria-label="Schließen">
              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>

          {selectedStatus !== "offen" && assignedNames(selected.id) && (
            <div className={`map-who ${selectedStatus}`}>
              {selectedStatus === "auf_dem_weg" ? "🚗 Auf dem Weg: " : "✓ Erledigt von: "}
              <strong>{assignedNames(selected.id)}</strong>
            </div>
          )}

          {!editingNote && selected.map_note && <div className="map-note">{selected.map_note}</div>}

          {editingNote && (
            <div className="map-note-edit">
              <input
                type="text"
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                placeholder='z.B. "nur Salz", "nur Müllhaus"'
                autoFocus
                maxLength={120}
              />
              <div className="map-note-edit-actions">
                <button className="map-btn ghost" onClick={() => setEditingNote(false)}>Abbrechen</button>
                <button className="map-btn primary" onClick={saveNote}>Speichern</button>
              </div>
            </div>
          )}

          {selected.lat != null && selected.lng != null && (
            <a
              className="map-action route"
              href={routeUrl(selected.lat, selected.lng)}
              target="_blank"
              rel="noopener noreferrer"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <polygon points="3 11 22 2 13 21 11 13 3 11" />
              </svg>
              Route starten
            </a>
          )}

          {canChangeStatus && (
            <div className="map-status-actions">
              {selectedStatus === "offen" && (
                <button className="map-action start" onClick={() => setShowStartModal(true)}>
                  Auf dem Weg
                </button>
              )}
              {selectedStatus !== "erledigt" ? (
                <button className="map-action done" onClick={() => quickDone(selected.id)} disabled={quickBusy}>
                  ✓ Erledigt (ohne Zeit)
                </button>
              ) : (
                <div className="map-done-info">✓ Heute erledigt</div>
              )}
            </div>
          )}

          {canChangeStatus && selectedStatus !== "erledigt" && (
            <div className="map-quick-meta">
              <button className="map-team-btn" onClick={() => setShowTeamPicker(true)}>
                👥 Team: <strong>{teamLabel || "Du"}</strong> <span>ändern</span>
              </button>
              <button className="map-team-btn" onClick={() => setShowDoneModal(true)}>
                ⏱ Erledigt + Zeit
              </button>
            </div>
          )}

          {canChangeStatus && selectedStatus === "offen" && (statuses.get(selected.id)?.currentRound ?? 1) > 1 && (
            <button className="map-btn ghost map-reset-btn" onClick={() => setConfirmUndoRoundId(selected.id)}>
              ↶ Neue Runde rückgängig
            </button>
          )}

          {canChangeStatus && selectedStatus !== "offen" && (
            <button className="map-btn ghost map-reset-btn" onClick={() => setConfirmResetId(selected.id)}>
              ↺ Zurück auf offen
            </button>
          )}

          {isAdmin && !editingNote && (
            <div className="map-admin-actions">
              <button className="map-btn ghost" onClick={() => startPlacing(selected)}>📍 Position ändern</button>
              <button
                className="map-btn ghost"
                onClick={() => {
                  setNoteDraft(selected.map_note ?? "");
                  setEditingNote(true);
                }}
              >
                ✏️ Hinweis
              </button>
              <button className="map-btn danger full" onClick={() => setConfirmRemoveId(selected.id)}>
                🗑️ Punkt entfernen
              </button>
            </div>
          )}
        </div>
      )}

      {/* Unplaced streets list (admin) */}
      {showUnplaced && (
        <div className="map-sheet tall" role="dialog" aria-label="Orte ohne Punkt">
          <div className="map-sheet-handle" />
          <div className="map-sheet-header">
            <div>
              <h3>Orte ohne Punkt</h3>
              <div className="map-sheet-meta">Antippen, dann Punkt auf der Karte setzen</div>
            </div>
            <button className="map-sheet-close" onClick={() => setShowUnplaced(false)} aria-label="Schließen">
              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
          <div className="map-unplaced-list">
            {unplaced.map((s) => (
              <button key={s.id} className="map-unplaced-item" onClick={() => startPlacing(s)}>
                <span>{s.name}</span>
                <small>{s.area_id ? areaNames.get(s.area_id) : ""}</small>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* "Neue Runde" chooser: whole city or one Gebiet */}
      {showRoundSheet && (
        <div className="map-sheet tall" role="dialog" aria-label="Neue Runde">
          <div className="map-sheet-handle" />
          <div className="map-sheet-header">
            <div>
              <h3>↻ Neue Runde</h3>
              <div className="map-sheet-meta">Erledigte Orte werden wieder auf offen gesetzt</div>
            </div>
            <button className="map-sheet-close" onClick={() => setShowRoundSheet(false)} aria-label="Schließen">
              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
          <div className="map-unplaced-list">
            <button
              className="map-unplaced-item"
              onClick={() => setConfirmRound({ label: `ganz ${city?.name ?? ""}`, ids: roundGroups.all })}
            >
              <span><strong>Ganze Stadt</strong></span>
              <small>{roundGroups.all.length} erledigt</small>
            </button>
            {roundGroups.areas.map((g) => (
              <button
                key={g.label}
                className="map-unplaced-item"
                onClick={() => setConfirmRound({ label: `Gebiet "${g.label}"`, ids: g.ids })}
              >
                <span>{g.label}</span>
                <small>{g.ids.length} erledigt</small>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* "Runde zurücknehmen" chooser: whole city or one Gebiet */}
      {showUndoSheet && (
        <div className="map-sheet tall" role="dialog" aria-label="Runde zurücknehmen">
          <div className="map-sheet-handle" />
          <div className="map-sheet-header">
            <div>
              <h3>↶ Runde zurücknehmen</h3>
              <div className="map-sheet-meta">Versehentlich gestartete neue Runde rückgängig machen</div>
            </div>
            <button className="map-sheet-close" onClick={() => setShowUndoSheet(false)} aria-label="Schließen">
              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
          <div className="map-unplaced-list">
            <button
              className="map-unplaced-item"
              onClick={() => setConfirmUndo({ label: `ganz ${city?.name ?? ""}`, ids: undoGroups.all })}
            >
              <span><strong>Ganze Stadt</strong></span>
              <small>{undoGroups.all.length} Orte</small>
            </button>
            {undoGroups.areas.map((g) => (
              <button
                key={g.label}
                className="map-unplaced-item"
                onClick={() => setConfirmUndo({ label: `Gebiet "${g.label}"`, ids: g.ids })}
              >
                <span>{g.label}</span>
                <small>{g.ids.length} Orte</small>
              </button>
            ))}
          </div>
        </div>
      )}

      {confirmUndo && (
        <ConfirmModal
          title="Neue Runde rückgängig machen?"
          message={`${confirmUndo.ids.length} Orte in ${confirmUndo.label} gehen zurück zur vorherigen Runde – mit Status, Zeiten und Team von vorher. Arbeitszeiten bleiben unverändert.`}
          confirmText="Rückgängig machen"
          onConfirm={() => runUndoRounds(confirmUndo.ids)}
          onCancel={() => setConfirmUndo(null)}
        />
      )}

      {confirmUndoRoundId && (
        <ConfirmModal
          title="Neue Runde rückgängig machen?"
          message={`"${streets.find((s) => s.id === confirmUndoRoundId)?.name ?? ""}" geht zurück zur vorherigen Runde – mit dem Status, den Zeiten und dem Team von vorher.`}
          confirmText="Rückgängig machen"
          onConfirm={() => undoRound(confirmUndoRoundId)}
          onCancel={() => setConfirmUndoRoundId(null)}
        />
      )}

      {confirmRound && (
        <ConfirmModal
          title="Neue Runde starten?"
          message={`${confirmRound.ids.length} erledigte Orte in ${confirmRound.label} werden wieder auf offen gesetzt (z.B. weil es nochmal geschneit hat). Die bisherigen Runden und Arbeitszeiten bleiben erhalten.`}
          confirmText="Neue Runde"
          onConfirm={() => runNewRound(confirmRound.ids)}
          onCancel={() => setConfirmRound(null)}
        />
      )}

      {showTeamPicker && (
        <TeamPickerModal
          date={today}
          currentUserId={user.id}
          onClose={() => setShowTeamPicker(false)}
          onSaved={(ids) => {
            setTeam(ids);
            setShowTeamPicker(false);
          }}
        />
      )}

      {toast && <div className="map-toast">{toast}</div>}

      {confirmResetId && (
        <ConfirmModal
          title="Zurück auf offen?"
          message={`"${streets.find((s) => s.id === confirmResetId)?.name ?? ""}" wird für heute wieder auf offen gesetzt. ${
            isAdmin
              ? "Die heutigen Arbeitszeit-Einträge ALLER Mitarbeiter für diesen Ort werden gelöscht."
              : "Deine heutige Arbeitszeit für diesen Ort wird gelöscht."
          }`}
          confirmText="Zurücksetzen"
          danger
          onConfirm={() => resetToOpen(confirmResetId)}
          onCancel={() => setConfirmResetId(null)}
        />
      )}

      {confirmRemoveId && (
        <ConfirmModal
          title="Punkt entfernen?"
          message={`Der Punkt für "${streets.find((s) => s.id === confirmRemoveId)?.name ?? ""}" wird von der Karte entfernt. Der Ort selbst und sein Status bleiben erhalten – du kannst den Punkt später neu setzen.`}
          confirmText="Entfernen"
          danger
          onConfirm={() => removePosition(confirmRemoveId)}
          onCancel={() => setConfirmRemoveId(null)}
        />
      )}

      {showDoneModal && selected && (
        <TeamCompletionModal
          streets={[{ id: selected.id, name: selected.name }]}
          date={today}
          currentUserId={user.id}
          preSelectedUsers={statuses.get(selected.id)?.assignedUsers ?? []}
          onClose={() => setShowDoneModal(false)}
          onSuccess={(times, userIds) => {
            setTeam(loadTeam(today, user.id));
            return handleDone(times, userIds);
          }}
        />
      )}

      {batchModal === "done" && pickedStreets.length > 0 && (
        <TeamCompletionModal
          streets={pickedStreets.map((s) => ({ id: s.id, name: s.name }))}
          date={today}
          currentUserId={user.id}
          preSelectedUsers={Array.from(new Set(pickedStreets.flatMap((s) => statuses.get(s.id)?.assignedUsers ?? [])))}
          onClose={() => setBatchModal(null)}
          onSuccess={async (times, userIds) => {
            setTeam(loadTeam(today, user.id));
            await handleDone(times, userIds);
            exitMultiMode();
          }}
        />
      )}

      {batchModal === "start" && pickedStreets.length > 0 && (
        <BatchStartModal
          streets={pickedStreets.map((s) => ({ id: s.id, name: s.name }))}
          date={today}
          currentUserId={user.id}
          onClose={() => setBatchModal(null)}
          onSuccess={(userIds) => {
            setTeam(loadTeam(today, user.id));
            setStatuses((prev) => {
              const next = new Map(prev);
              pickedStreets.forEach((s) => next.set(s.id, { status: "auf_dem_weg", assignedUsers: userIds }));
              return next;
            });
            exitMultiMode();
            showToast(`${pickedStreets.length} Ort(e) gestartet`);
          }}
        />
      )}

      {showStartModal && selected && (
        <BatchStartModal
          streets={[{ id: selected.id, name: selected.name }]}
          date={today}
          currentUserId={user.id}
          onClose={() => setShowStartModal(false)}
          onSuccess={(userIds) => {
            setShowStartModal(false);
            setTeam(loadTeam(today, user.id));
            setStatuses((prev) => new Map(prev).set(selected.id, { status: "auf_dem_weg", assignedUsers: userIds }));
            showToast("Gestartet");
          }}
        />
      )}
    </div>
  );
}
