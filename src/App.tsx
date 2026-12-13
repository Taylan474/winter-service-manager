import { useEffect, useState, lazy, Suspense } from "react";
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
  // true when the role could not be loaded (no team account, or no connection)
  const [noAccess, setNoAccess] = useState(false);

  // Load user role from DB - with cache and timeout.
  // On failure: use the last known role of THIS user, otherwise no access
  // (only admin + mitarbeiter accounts may use the app), and keep retrying in the background.
  const fetchUserRole = async (userId: string, attempt = 0): Promise<void> => {
    try {
      const timeoutPromise = new Promise<null>((resolve) =>
        setTimeout(() => resolve(null), 5000)
      );

      const dataPromise = fetchUserRoleWithCache(userId);
      const userData = await Promise.race([dataPromise, timeoutPromise]);

      if (userData && isValidRole(userData.role)) {
        setRole(userData.role);
        setNoAccess(false);
        setUserName(userData.name || "");
        localStorage.setItem(roleCacheKey(userId), userData.role);
        return;
      }
      throw new Error("role not loaded");
    } catch (error) {
      console.warn("Role could not be loaded, using fallback:", error);
      const cached = localStorage.getItem(roleCacheKey(userId));
      if (isValidRole(cached)) {
        setRole(cached);
        setNoAccess(false);
      } else {
        setRole(null);
        setNoAccess(true);
      }
      if (attempt < 5) {
        setTimeout(() => fetchUserRole(userId, attempt + 1), 3000 * (attempt + 1));
      }
    }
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
          // fetchUserRole has its own timeout, won't block forever
          await fetchUserRole(session.user.id);
        }
      } catch (error) {
        console.error('Session loading error:', error);
      } finally {
        // Guarantee loading state ends
        setIsLoading(false);
      }
    };

    getSession();

    const { data: listener } = supabase.auth.onAuthStateChange(
      async (event, session) => {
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
          await fetchUserRole(session.user.id);
        } else {
          setUser(null);
          setRole(null);
          setNoAccess(false);
          setPasswordChanged(null);
        }
        // Ensure loading is off after auth state changes
        setIsLoading(false);
      }
    );

    return () => {
      listener.subscription.unsubscribe();
    };
  }, []);

  // Log out user and reset state
  const handleLogout = async () => {
    try {
      // Reset state first for immediate UI change
      setUser(null);
      setRole(null);
      setNoAccess(false);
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
      setRole(null);
      setPasswordChanged(null);
    }
  };

  // Callback when password was successfully changed
  const handlePasswordChanged = () => {
    setPasswordChanged(true);
  };

  // Loading state
  if (isLoading) {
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
  if (noAccess || !role) {
    return (
      <div className="no-access-screen">
        <div className="no-access-box">
          <h2>Kein Zugriff</h2>
          <p>
            Dein Konto ist nicht für den Winterdienst freigeschaltet, oder die Verbindung ist gerade gestört.
            Bitte wende dich an deinen Administrator.
          </p>
          <div className="no-access-actions">
            <button className="no-access-retry" onClick={() => fetchUserRole(user.id)}>Erneut versuchen</button>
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
