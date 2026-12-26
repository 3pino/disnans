/** Waits until `ready` answers true, `ms` at most */
export async function waitUntil(ready: () => boolean, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (!ready() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 50));
}
