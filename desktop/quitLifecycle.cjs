// A single quit attempt owns the asynchronous stop. Further Quit events cannot
// start another cleanup or helper. Forced exit is only the user's explicit choice.
function createQuitHandler({ stop, showStopping, showFailure, chooseAfterFailure, quit, exit }) {
  let allowed = false;
  let pending = null;
  return function beforeQuit(event) {
    if (allowed) return;
    event.preventDefault();
    if (pending) return pending;
    showStopping();
    pending = Promise.resolve().then(stop).then(() => {
      allowed = true;
      quit();
    }, async () => {
      showFailure();
      let decision = 'wait';
      try { decision = await chooseAfterFailure(); } catch { /* keep the app stopped */ }
      if (decision === 'quit') {
        allowed = true;
        exit(0);
      }
    }).finally(() => { pending = null; });
    return pending;
  };
}
module.exports = { createQuitHandler };
