/**
 * Poll only visible pages. Idle queues still discover work started elsewhere.
 * @param {{poll: () => unknown | Promise<unknown>, active: () => boolean,
 *   enabled?: () => boolean, interval?: number, idleInterval?: number,
 *   visibility?: Pick<Document, 'hidden' | 'addEventListener' | 'removeEventListener'>}} options
 */
function createTaskPoller({poll, active, enabled = () => true, interval = 3000, idleInterval = 30000, visibility = document}) {
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    let running = false, stopped = false, refreshPending = false;
    const schedule = () => {
        clearTimeout(timer);
        if (!stopped && !visibility.hidden) timer = setTimeout(tick, active() ? interval : idleInterval);
    };
    async function tick() {
        clearTimeout(timer);
        if (stopped || visibility.hidden) return;
        if (running) { refreshPending = true; return; }
        running = true;
        try { if (enabled()) await poll(); }
        catch { /* Preserve the last progress snapshot; retry on the next tick. */ }
        finally {
            running = false;
            if (refreshPending && !stopped && !visibility.hidden) { refreshPending = false; void tick(); }
            else { refreshPending = false; schedule(); }
        }
    }
    const onVisibility = () => {
        clearTimeout(timer);
        if (!visibility.hidden) void tick();
    };
    visibility.addEventListener('visibilitychange', onVisibility);
    void tick();
    return {
        refresh: tick,
        reschedule: schedule,
        stop() { stopped = true; clearTimeout(timer); visibility.removeEventListener('visibilitychange', onVisibility); }
    };
}
