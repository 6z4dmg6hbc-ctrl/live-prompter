export const OFFLINE_LISTEN_NOTICE =
  "Live listening needs an internet connection. Ordered still works with Prev, Next, or Timed. Clues still works if you type a search.";

export function isOffline(nav = globalThis.navigator) {
  return nav?.onLine === false;
}

export function offlineListenNotice() {
  return OFFLINE_LISTEN_NOTICE;
}
