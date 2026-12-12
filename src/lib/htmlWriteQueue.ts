/**
 * Per-(vault, path) write serialization queue shared between HtmlViewer and
 * App.tsx's window-close save handler. Guarantees writes to the same HTML file
 * commit strictly in submission order without delaying unrelated paths.
 */

const queues = new Map<string, Promise<unknown>>();

function keyFor(vault: string, filePath: string): string {
  return `${vault}\0${filePath}`;
}

export function enqueueHtmlWrite<T>(
  vault: string,
  filePath: string,
  task: () => Promise<T>,
): Promise<T> {
  const key = keyFor(vault, filePath);
  const prev = queues.get(key) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(task);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  const cleanup = tail.finally(() => {
    if (queues.get(key) === cleanup) {
      queues.delete(key);
    }
  });
  queues.set(key, cleanup);
  return run;
}

export async function awaitPendingHtmlWrites(vault: string, filePath: string): Promise<void> {
  const pending = queues.get(keyFor(vault, filePath));
  if (pending) {
    await pending;
  }
}
