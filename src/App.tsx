import { useEffect, useRef, useState, lazy, Suspense } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import { supabase } from "./lib/supabase";
import { fetchUserRoleWithCache, dataCache } from "./lib/data-cache";
import Login from "./pages/Login";
import Cities from "./pages/Cities";
import Streets from "./pages/Streets";
import Billing from "./pages/Billing";
import WorkHours from "./pages/WorkHours";
import ForcePasswordChange from "./components/ForcePasswordChange";
import ConnectionIndicator from "./components/ConnectionIndicator";
import GlobalToast from "./components/GlobalToast";

// Map view is loaded on demand (Leaflet is large - keeps the normal app fast on phones)
const MapView = lazy(() => import("./pages/MapView"));
const DailyOverview = lazy(() => import("./pages/DailyOverview"));

type UserRole = "admin" | "mitarbeiter" | null;

// Last role that was successfully loaded for a user (used if the DB is slow/unreachable).
// Never falls back to a HIGHER role than the user actually had.
const roleCacheKey = (userId: string) => `winterdienst_last_role_${userId}`;
const isValidRole = (r: unknown): r is Exclude<UserRole, null> => r === "admin" || r === "mitarbeiter";

// Main App component that manages authentication and renders either the Login page or Cities page.
function App() {
  const [user, setUser] = useState<any>(null);
  const [role, setRole] = useState<UserRole>(null);
  const [userName, setUserName] = useState<string>("");
  const [passwordChanged, setPasswordChanged] = useState<boolean | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  // true ONLY when the database says: this login has no team account
  const [noAccess, setNoAccess] = useState(false);
  // true when the role could not be loaded because of the connection (keeps retrying)
  const [roleError, setRoleError] = useState(false);
  // User whose role is loaded / being loaded (avoids reloading on every token refresh)
  const roleUserRef = useRef<string | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearRetry = () => {
    if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    retryTimerRef.current = null;
  };

  // Load the role of the logged-in user.
  // - found -> use it (and remember it on this device)
  // - DB says "no such user" (asked twice) -> "Kein Zugriff"
  // - connection problem -> last known role of THIS user, otherwise "Verbindung wird
  //   hergestellt" - never "Kein Zugriff" - and keep retrying in the background
  const loadRole = async (userId: string, attempt = 0): Promise<void> => {
    clearRetry();
    const retryLater = () => {
      retryTimerRef.current = setTimeout(
        () => loadRole(userId, attempt + 1),
        Math.min(2000 * (attempt + 1), 15000)
      );
    };
    try {
      const timeout = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("timeout")), 8000)
      );
      const userData = await Promise.race([fetchUserRoleWithCache(userId, attempt > 0), timeout]);
      if (roleUserRef.current !== userId) return; // logged out meanwhile

      if (userData && isValidRole(userData.role)) {
        setRole(userData.role);
        setUserName(userData.name || "");
        setNoAccess(false);
        setRoleError(false);
        localStorage.setItem(roleCacheKey(userId), userData.role);
        return;
      }

      // "No such user": ask once more (after 1s) before showing "Kein Zugriff"
      if (!userData && attempt === 0) {
        retryTimerRef.current = setTimeout(() => loadRole(userId, 1), 1000);
        return;
      }
      localStorage.removeItem(roleCacheKey(userId));
      setRole(null);
      setRoleError(false);
      setNoAccess(true);
    } catch (error) {
      if (roleUserRef.current !== userId) return;
      console.warn("Role could not be loaded, retrying:", error);
      const cached = localStorage.getItem(roleCacheKey(userId));
      if (isValidRole(cached)) {
        setRole(cached);
        setNoAccess(false);
      } else {
        setRoleError(true);
      }
      retryLater();
    }
  };

  // Start loading the role for this user (only once per user, not on every token refresh)
  const ensureRole = (userId: string): Promise<void> | null => {
    if (roleUserRef.current === userId) return null;
    roleUserRef.current = userId;
    setRole(null);
    setNoAccess(false);
    setRoleError(false);
    return loadRole(userId);
  };

  const resetRoleState = () => {
    roleUserRef.current = null;
    clearRetry();
    setRole(null);
    setNoAccess(false);
    setRoleError(false);
  };

  // Read password_changed from user_metadata (more reliable than DB)
  const checkPasswordChanged = (authUser: any): boolean => {
    // Check user_metadata (set at signUp)
    const metadata = authUser?.user_metadata;
    if (metadata && typeof metadata.password_changed === 'boolean') {
      return metadata.password_changed;
    }
    // Fallback: Existing users without metadata -> password was already changed
    return true;
  };

  // Listen for authentication on load and changes
  useEffect(() => {
    // Load session on component mount - optimized logic with robust timeout handling
    const getSession = async () => {
      setIsLoading(true);
      
      try {
        // Try to load the session - wait max 3s
        const timeoutPromise = new Promise<null>((resolve) => 
          setTimeout(() => resolve(null), 3000)
        );
        
        const sessionPromise = supabase.auth.getSession().then(({ data }) => data?.session);
        
        const session = await Promise.race([sessionPromise, timeoutPromise]);
        
        if (session) {
          setUser(session.user);
          setPasswordChanged(checkPasswordChanged(session.user));
          // loadRole has its own timeout, won't block forever
          await ensureRole(session.user.id);
        }
      } catch (error) {
        console.error('Session loading error:', error);
      } finally {
        // Guarantee loading state ends
        setIsLoading(false);
      }
    };

    getSession();

    // IMPORTANT: never await Supabase calls inside this callback. Supabase runs it
    // while holding its auth lock (app start, token refresh, app back in foreground),
    // so a query in here waits for that lock -> blocks until timeout.
    const { data: listener } = supabase.auth.onAuthStateChange(
      (event, session) => {
        // On USER_UPDATED: User object has changed (e.g. after password change)
        // -> We need to read the new state
        if (event === 'USER_UPDATED' && session?.user) {
          setUser(session.user);
          setPasswordChanged(checkPasswordChanged(session.user));
          return;
        }
        
        if (session?.user) {
          setUser(session.user);
          setPasswordChanged(checkPasswordChanged(session.user));
          const userId = session.user.id;
          if (roleUserRef.current !== userId) {
            // Run after the callback has returned (auth lock released)
            setTimeout(() => {
              ensureRole(userId)?.finally(() => setIsLoading(false));
            }, 0);
            return;
          }
        } else {
          setUser(null);
          resetRoleState();
          setPasswordChanged(null);
        }
        // Ensure loading is off after auth state changes
        setIsLoading(false);
      }
    );

    return () => {
      listener.subscription.unsubscribe();
      clearRetry();
    };
  }, []);

  // Log out user and reset state
  const handleLogout = async () => {
    try {
      // Reset state first for immediate UI change
      setUser(null);
      resetRoleState();
      setPasswordChanged(null);
      setIsLoading(false);
      
      // Clear cache on logout
      dataCache.clear();
      
      // Then sign out from Supabase
      await supabase.auth.signOut();
    } catch (error) {
      console.error('Logout error:', error);
      // Reset state anyway
      setUser(null);
      resetRoleState();
      setPasswordChanged(null);
    }
  };

  // Callback when password was successfully changed
  const handlePasswordChanged = () => {
    setPasswordChanged(true);
  };

  // Loading state (also while the role of a logged-in user is still being loaded)
  const roleLoading = !!user && passwordChanged !== false && !role && !noAccess && !roleError;
  if (isLoading || roleLoading) {
    return (
      <div style={{
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        height: '100dvh',
        background: '#1a1a1a',
        color: '#fff'
      }}>
        <div style={{ textAlign: 'center' }}>
          <div className="spinner" style={{
            width: '40px',
            height: '40px',
            margin: '0 auto 1rem',
            border: '4px solid #333',
            borderTop: '4px solid #646cff',
            borderRadius: '50%',
            animation: 'spin 1s linear infinite'
          }}></div>
          <p>Lade...</p>
        </div>
      </div>
    );
  }

  // Not logged in -> show login page
  if (!user) {
    return <Login />;
  }

  // Logged in but password not changed yet -> force password change
  if (passwordChanged === false) {
    return (
      <ForcePasswordChange
        user={user}
        onPasswordChanged={handlePasswordChanged}
        onLogout={handleLogout}
      />
    );
  }

  // Logged in, but not a team account (or role could not be loaded)
  if (!role) {
    return (
      <div className="no-access-screen">
        <div className="no-access-box">
          {noAccess ? (
            <>
              <h2>Kein Zugriff</h2>
              <p>
                Dein Konto ist nicht für den Winterdienst freigeschaltet.
                Bitte wende dich an deinen Administrator.
              </p>
            </>
          ) : (
            <>
              <h2>Keine Verbindung</h2>
              <p>
                Deine Daten konnten gerade nicht geladen werden. Die App versucht es automatisch weiter –
                bitte Internetverbindung prüfen.
              </p>
            </>
          )}
          <div className="no-access-actions">
            <button
              className="no-access-retry"
              onClick={() => {
                setRoleError(false);
                setNoAccess(false);
                loadRole(user.id, 1);
              }}
            >
              Erneut versuchen
            </button>
            <button className="no-access-logout" onClick={handleLogout}>Abmelden</button>
          </div>
        </div>
      </div>
    );
  }

  // Logged in and password was changed -> show main application
  return (
    <>
      <ConnectionIndicator />
      <GlobalToast />
      <Routes>
        <Route path="/" element={<Cities role={role} user={user} onLogout={handleLogout} />} />
        <Route path="/city/:citySlug" element={<Streets role={role} user={user} onLogout={handleLogout} />} />
        <Route path="/billing" element={<Billing role={role} userId={user.id} />} />
        <Route
          path="/karte"
          element={
            <Suspense fallback={<div style={{ height: "100dvh", display: "flex", alignItems: "center", justifyContent: "center", background: "#1a1a1a", color: "#fff" }}>Karte wird geladen…</div>}>
              <MapView role={role} user={user} />
            </Suspense>
          }
        />
        <Route
          path="/tagesuebersicht"
          element={
            <Suspense fallback={<div style={{ minHeight: "100dvh", background: "#1a1a1a", color: "#fff", padding: "2rem" }}>Lade…</div>}>
              <DailyOverview role={role} />
            </Suspense>
          }
        />
        <Route path="/meine-stunden" element={<WorkHours userId={user.id} userName={userName || user.email} role={role} />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </>
  );
}

export default App;
