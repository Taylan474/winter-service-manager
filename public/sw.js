// Minimal service worker: makes the app installable ("Zum Startbildschirm hinzufügen").
// It intentionally does NOT cache anything, so workers always get the newest version
// and live data straight from the server.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {
  // network only (browser default)
});
