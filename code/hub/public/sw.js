// Haven phone app service worker: shows alerts sent by the notify function (Web Push).
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let a = {};
  try {
    a = event.data ? event.data.json() : {};
  } catch {
    a = { title: "Haven", body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(
    self.registration.showNotification(a.title || "Haven", {
      body: a.body || "",
      tag: a.tag || "haven",
      renotify: true,                       // a new alert for the same room still buzzes
      requireInteraction: !!a.urgent,       // GET OUT stays on screen until tapped
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      vibrate: a.urgent ? [300, 100, 300, 100, 300] : [150],
      data: { url: a.url || "/" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || "/", self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((wins) => {
      for (const w of wins) {
        if ("focus" in w) {
          w.navigate(url);
          return w.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});
