import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { MapContainer, TileLayer, Marker, Circle, CircleMarker, Tooltip, useMapEvents } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { supabase } from "../lib/supabase";
import { markStreetsDone, resetStreetToOpen, toDateString, type StreetStatus } from "../lib/street-status";
import TeamCompletionModal from "../components/TeamCompletionModal";
import BatchStartModal from "../components/BatchStartModal";
import ConfirmModal from "../components/ConfirmModal";
import "../styles/mapview.css";

type UserRole = "admin" | "mitarbeiter" | "gast" | null;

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

// Cache marker icons (one per status/selected combination)
const iconCache = new Map<string, L.DivIcon>();
function pinIcon(status: StreetStatus, selected: boolean): L.DivIcon {
  const key = `${status}-${selected}`;
  let icon = iconCache.get(key);
  if (!icon) {
    icon = L.divIcon({
      className: "map-pin-wrap",
      html: `<div class="map-pin ${status}${selected ? " selected" : ""}"><span class="map-pin-dot"></span></div>`,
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
    load();
    return () => {
      cancelled = true;
    };
  }, [city, showToast]);

  // ---- Status for today + realtime updates ----
  const fetchStatuses = useCallback(async () => {
    const { data } = await supabase
      .from("daily_street_status")
      .select("street_id, status, assigned_users")
      .eq("date", today);
    const next = new Map<string, StatusInfo>();
    (data ?? []).forEach((row) => {
      next.set(row.street_id, { status: row.status as StreetStatus, assignedUsers: row.assigned_users ?? [] });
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
          const row = payload.new as { street_id?: string; status?: StreetStatus; assigned_users?: string[] };
          if (!row?.street_id || !row.status) {
            fetchStatuses();
            return;
          }
          setStatuses((prev) =>
            new Map(prev).set(row.street_id!, { status: row.status!, assignedUsers: row.assigned_users ?? [] })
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

  // Back to "offen" (e.g. "erledigt" pressed by mistake)
  const resetToOpen = async (streetId: string) => {
    setConfirmResetId(null);
    const ok = await resetStreetToOpen(streetId, today, user.id, isAdmin);
    if (!ok) return;
    setStatuses((prev) => new Map(prev).set(streetId, { status: "offen", assignedUsers: [] }));
    showToast("Zurück auf offen");
  };

  const handleMapClick = (latlng: L.LatLng) => {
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

  // ---- Render ----
  if (role === "gast") {
    return (
      <div className="map-page map-message">
        <p>Als Gast hast du keinen Zugriff auf die Karte.</p>
        <button className="map-btn" onClick={() => navigate("/")}>Zurück</button>
      </div>
    );
  }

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
            icon={pinIcon(statusOf(s.id), s.id === selectedId)}
            eventHandlers={{ click: () => !placingId && selectStreet(s) }}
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
      {!placingId && (
        <div className={`map-fabs ${selected ? "with-sheet" : ""}`}>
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

      {/* Detail sheet */}
      {selected && !placingId && (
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
                <button className="map-action done" onClick={() => setShowDoneModal(true)}>
                  ✓ Erledigt
                </button>
              ) : (
                <div className="map-done-info">✓ Heute erledigt</div>
              )}
            </div>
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
          onSuccess={handleDone}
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
            setStatuses((prev) => new Map(prev).set(selected.id, { status: "auf_dem_weg", assignedUsers: userIds }));
            showToast("Gestartet");
          }}
        />
      )}
    </div>
  );
}
