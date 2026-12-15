// @ts-check
// Background runs and timer wake-ups, for the Board view's Running list. Also loaded by the tests under Node.

/** Past its usual time plus half again, a run is an alert (src/runs.ts, ALERT_FACTOR). */
const ALERT_FACTOR = 1.5;
/** A timer this long past due with nothing written since died with its chat. */
const MISSED_MS = 2 * 60 * 1000;

/** Why a run needs the owner: '' (none), 'stopped' (released with its chat) or 'late' (past its usual time). */
function runAlert(/** @type {{startedAt: number, minutes: number, status?: string}} */ run, /** @type {number} */ now) {
  if (run.status === 'stopped' || run.status === 'killed') {
    return 'stopped';
  }
  return now > run.startedAt + run.minutes * 60000 * ALERT_FACTOR ? 'late' : '';
}

/** 'missed' once a timer is well past due and the chat wrote nothing since; else ''. */
function timerAlert(/** @type {{due: number}} */ wakeup, /** @type {number} */ now) {
  return now > wakeup.due + MISSED_MS ? 'missed' : '';
}

if (typeof module !== 'undefined') {
  module.exports = { ALERT_FACTOR, runAlert, timerAlert };
}
