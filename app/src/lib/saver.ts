/**
 * Saves at a steady pace however often things change.
 *
 * A debounce waits for a quiet moment, and download progress never leaves one,
 * so nothing would reach the disk until every download ended. This saves at
 * most once per `ms`, and always saves the latest state.
 */
export function createSaver(write: () => void, ms: number) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
    write();
  };
  return {
    /** Something changed: save within `ms`. */
    poke() {
      timer ??= setTimeout(flush, ms);
    },
    /** Save now if anything is waiting. */
    flush,
  };
}
