// Firefox Android only. Supply the requesting tab's live PCM as an ordinary
// media response. Never cache audio, fetch from the network or proxy other URLs.
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !/^\/_midi_stream\/[a-f0-9-]+\.wav$/.test(url.pathname)) return;
  // Keep the port alive after the headers have been delivered.
  let finish;
  event.waitUntil(new Promise(resolve => { finish = resolve; }));
  event.respondWith(stream(event.clientId, url.href, finish).catch(() => {
    finish();
    return Response.error();
  }));
});

async function stream(id, url, finish) {
  const client = id && await self.clients.get(id);
  if (!client) { finish(); return Response.error(); }
  const { port1, port2 } = new MessageChannel();
  function close() {
    port1.onmessage = null;
    port1.close();
    finish();
  }
  const body = new ReadableStream({
    start(controller) {
      port1.onmessage = ({ data }) => {
        if (data) controller.enqueue(data);
        else { controller.close(); close(); }
      };
      client.postMessage({ type: 'midi-stream', url }, [port2]);
    },
    cancel: close,
  });
  return new Response(body, { headers: { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' } });
}
