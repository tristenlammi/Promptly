/** A worker that says when it's time. A page's own timers are held back to
 *  once a minute when its tab has been hidden for a while; a worker's aren't. */
let timer: ReturnType<typeof setTimeout> | undefined;
self.onmessage = (e: MessageEvent<number | null>) => {
  clearTimeout(timer);
  if (e.data === null) return;
  const at = e.data;
  const wait = () => {
    const left = at - Date.now();
    if (left <= 0) self.postMessage(at);
    else timer = setTimeout(wait, Math.min(left, 60_000)); // (a computer that slept)
  };
  wait();
};
