export const APP_VERSION = "v22";
export const CACHE_PREFIX = "live-prompter-";
export const OFFLINE_UPDATE_MESSAGE = "You're offline — connect to the internet to update.";
export const SKIP_WAITING_MESSAGE = { type: "SKIP_WAITING" };

export async function clearAppCaches(cacheStorage) {
  if (!cacheStorage || typeof cacheStorage.keys !== "function" || typeof cacheStorage.delete !== "function") {
    return [];
  }
  const keys = await cacheStorage.keys();
  const ours = keys.filter((key) => String(key).startsWith(CACHE_PREFIX));
  await Promise.all(ours.map((key) => cacheStorage.delete(key)));
  return ours;
}

function postSkipWaiting(worker) {
  if (!worker || typeof worker.postMessage !== "function") return;
  try {
    worker.postMessage(SKIP_WAITING_MESSAGE);
  } catch {
    // A missing or closed worker should not block the reload.
  }
}

async function activateWaitingWorkers(registration) {
  if (!registration) return;
  postSkipWaiting(registration.waiting);
  postSkipWaiting(registration.installing);
}

async function currentRegistration(serviceWorker) {
  if (!serviceWorker) return null;
  if (typeof serviceWorker.getRegistration === "function") {
    return (await serviceWorker.getRegistration()) || null;
  }
  if (serviceWorker.ready) return serviceWorker.ready;
  return null;
}

export async function updateApp(env = {}) {
  const nav = env.navigator ?? globalThis.navigator;
  if (nav?.onLine === false) {
    return {
      ok: false,
      offline: true,
      reloaded: false,
      message: OFFLINE_UPDATE_MESSAGE,
    };
  }

  const serviceWorker = nav?.serviceWorker;
  if (serviceWorker) {
    try {
      let registration = await currentRegistration(serviceWorker);
      if (registration && typeof registration.update === "function") {
        try {
          await registration.update();
        } catch {
          // Keep going so a manual reload can still pick up fresh files.
        }
        registration = (await currentRegistration(serviceWorker)) || registration;
      }
      await activateWaitingWorkers(registration);
    } catch {
      // Missing or blocked service workers should not stop a manual reload.
    }
  }

  try {
    await clearAppCaches(env.caches ?? globalThis.caches);
  } catch {
    // Cache clearing is best-effort. Reload still asks the network for the latest files.
  }

  const reload = env.reload ?? (() => globalThis.location?.reload?.());
  reload();
  return {
    ok: true,
    offline: false,
    reloaded: true,
    message: "Updating…",
  };
}
