const EVERY = 2000;

/** Calls `poll` every two seconds, and when the user comes back to the window. Returns what ends it. */
export function whileVisible(poll: () => void): () => void {
  const pollIfVisible = () => {
    if (!document.hidden) poll();
  };
  const timer = setInterval(pollIfVisible, EVERY);
  window.addEventListener('focus', pollIfVisible);
  document.addEventListener('visibilitychange', pollIfVisible);
  return () => {
    clearInterval(timer);
    window.removeEventListener('focus', pollIfVisible);
    document.removeEventListener('visibilitychange', pollIfVisible);
  };
}
