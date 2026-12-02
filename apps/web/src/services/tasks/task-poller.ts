export interface TaskPollerOptions<S> {
  read: () => Promise<S>;
  display: (snapshot: S) => void;
  live: () => boolean;
  activeDelay?: number;
  idleDelay?: number;
}

export function createTaskPoller<S>({
  read,
  display,
  live,
  activeDelay = 3000,
  idleDelay = 30000,
}: TaskPollerOptions<S>) {
  let enabled = false,
    stopped = false,
    requested = false;
  let revision = 0;
  let running: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function refresh() {
    if (!enabled || stopped) return Promise.resolve();
    clearTimeout(timer);
    requested = true;
    if (!running)
      running = Promise.resolve()
        .then(async () => {
          while (enabled && requested && !stopped) {
            requested = false;
            const version = revision;
            try {
              const snapshot = await read();
              if (enabled && !stopped && revision === version)
                display(snapshot);
            } catch {
              /* Keep the last visible state until the next refresh. */
            }
          }
        })
        .finally(() => {
          running = undefined;
          if (!stopped && enabled) {
            if (requested) void refresh();
            else
              timer = setTimeout(
                () => void refresh(),
                live() ? activeDelay : idleDelay,
              );
          }
        });
    return running;
  }

  function setVisible(visible: boolean) {
    if (visible === enabled || stopped) return;
    enabled = visible;
    revision++;
    if (visible) void refresh();
    else {
      requested = false;
      clearTimeout(timer);
    }
  }

  function stop() {
    setVisible(false);
    stopped = true;
  }
  return { refresh, setVisible, stop };
}
