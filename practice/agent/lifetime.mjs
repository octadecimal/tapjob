// Ends what a rehearsal started, once and in reverse order, however it ends: a
// normal finish, an error or an interrupt. A hard kill runs nothing here. Then
// the browser and the agent close by themselves when their pipes break, and
// only the temporary folder is left.
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'];

export function createLifetime({ on = process, exit = (code) => process.exit(code) } = {}) {
  const closers = [];
  let ending = null;
  const end = () => {
    ending ??= (async () => {
      while (closers.length) await Promise.resolve().then(closers.pop()).catch(() => {});
      for (const [event, listener] of listeners) on.removeListener(event, listener);
    })();
    return ending;
  };
  const leave = (code) => async (why) => {
    if (why instanceof Error) console.error(why.message);
    await end();
    exit(code);
  };
  const listeners = [...SIGNALS.map((signal) => [signal, leave(130)]), ['uncaughtException', leave(1)], ['unhandledRejection', leave(1)]];
  for (const [event, listener] of listeners) on.on(event, listener);
  // Something started while the rest is being closed is closed at once.
  const add = (close) => {
    if (ending) return void Promise.resolve().then(close).catch(() => {});
    closers.push(close);
  };
  return { add, end, get ended() { return ending !== null; } };
}
