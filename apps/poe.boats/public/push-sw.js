// Shows POE.BOATS Web Push notifications and opens their page when clicked.
self.addEventListener("push", (event) => {
    let message = { title: "POE.BOATS", body: "", url: "/" };
    try {
        message = { ...message, ...event.data?.json() };
    } catch {
        message.body = event.data?.text() ?? "";
    }
    event.waitUntil(
        self.registration.showNotification(message.title, {
            body: message.body,
            icon: "/logo.avif",
            tag: "boss-rota",
            renotify: true,
            data: { url: message.url },
        }),
    );
});

self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    const url = new URL(event.notification.data?.url ?? "/", self.location.origin).href;
    event.waitUntil(
        self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
            const open = windows.find((client) => client.url === url);
            return open ? open.focus() : self.clients.openWindow(url);
        }),
    );
});
