// The reel, fed to its video through Media Source Extensions from one download
// that is never abandoned.
//
// Played straight from its URL, a video seeks by abandoning the range request it
// has open and starting another, and over HTTP/3 this host now and then stops
// answering after an abandoned request, for good: the video sticks mid-seek and
// nothing brings it back but a reload. Chrome also abandons its own request when
// a paused video has loaded what it wants. Here the file comes down in a single
// request, start to end, and every seek lands in data the page already holds.
//
// The file is fragmented MP4 (ffmpeg -movflags
// +frag_keyframe+empty_moov+default_base_moof+global_sidx). Its moov carries no
// length, so the length is read from the segment index (sidx) at its head.

const downloads = new Map();
const PIECE = 2 ** 20;

export const canStream = (type) =>
  typeof window !== "undefined" &&
  typeof window.MediaSource === "function" &&
  window.MediaSource.isTypeSupported(type);

const join = (chunks, from, to) => {
  const size = chunks.slice(from, to).reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(size);
  let at = 0;
  for (let i = from; i < to; i++) {
    out.set(chunks[i], at);
    at += chunks[i].length;
  }
  return out;
};

// The longest track's length in seconds, from the sidx boxes among the file's
// leading boxes; null while they haven't all arrived, 0 if the file has none.
export function readDuration(head) {
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const u32 = (at) => view.getUint32(at);
  const u64 = (at) => u32(at) * 2 ** 32 + u32(at + 4);
  let longest = 0;
  for (let at = 0; at + 8 <= head.length; ) {
    const size = u32(at);
    const type = String.fromCharCode(...head.subarray(at + 4, at + 8));
    if (type === "moof" || type === "mdat") return longest;
    if (size < 8) return 0;
    if (at + size > head.length) return null;
    if (type === "sidx") {
      const version = head[at + 8];
      const timescale = u32(at + 16);
      let p = at + 20 + (version === 0 ? 8 : 16) + 2;
      const count = view.getUint16(p);
      p += 2;
      let total = 0;
      for (let i = 0; i < count; i++, p += 12) total += u32(p + 4);
      longest = Math.max(longest, total / timescale);
    }
    at += size;
  }
  return null;
}

// One download per URL for the life of the page. It carries on if the player
// closes, rather than abandoning its request, and reopening the player feeds
// from what it already holds.
function download(url) {
  if (downloads.has(url)) return downloads.get(url);
  const d = { chunks: [], bytes: 0, done: false, failed: false, duration: null, listeners: new Set() };
  downloads.set(url, d);
  const notify = () => d.listeners.forEach((listener) => listener());
  (async () => {
    try {
      const response = await fetch(url);
      // A missing file can be answered with the site's own page, which Safari
      // takes in without an error.
      const isVideo = response.headers.get("content-type")?.startsWith("video/");
      if (!response.ok || !response.body || !isVideo) throw new Error(`reel: ${response.status}`);
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        // From the browser's cache the file can come as one piece of tens of
        // megabytes, and Safari refuses an append that size.
        for (let at = 0; at < value.length; at += PIECE) d.chunks.push(value.subarray(at, at + PIECE));
        d.bytes += value.length;
        // The index sits in the first kilobytes; past a megabyte there is none.
        if (d.duration === null) d.duration = d.bytes > 2 ** 20 ? 0 : readDuration(join(d.chunks, 0, d.chunks.length));
        notify();
      }
      d.done = true;
    } catch {
      d.failed = true;
      downloads.delete(url);
    }
    notify();
  })();
  return d;
}

// Appends are kept to a few megabytes, so a reopen with the whole file in hand
// doesn't hand the decoder 87 MB in one go, and come at most every tenth of a
// second: the network delivers in pieces of a few kilobytes, and an append for
// each, thousands while the reel comes down, held up seeks in a scrub. (A
// quarter second made Chrome's picture stall for one in each scrub.)
const APPEND_BYTES = 4 * 1024 * 1024;
const APPEND_EVERY_MS = 100;

// Plays `url` in `video` through a MediaSource. Calls onFail if the download or
// an append fails, so the caller can fall back to the plain file. Returns a
// function that detaches it.
export function streamInto(video, url, type, { onFail }) {
  const d = download(url);
  const source = new window.MediaSource();
  const objectUrl = URL.createObjectURL(source);
  let buffer = null;
  let next = 0;
  let durationSet = false;
  let detached = false;
  let lastAppend = -Infinity;
  let timer = null;

  const fail = () => {
    if (detached) return;
    detach();
    onFail();
  };

  const pump = () => {
    if (detached) return;
    if (d.failed) return fail();
    if (!buffer || buffer.updating || source.readyState !== "open") return;
    if (!durationSet && d.duration) {
      source.duration = d.duration;
      durationSet = true;
    }
    if (next < d.chunks.length) {
      const wait = lastAppend + APPEND_EVERY_MS - performance.now();
      if (wait > 0 && !d.done) {
        timer ??= setTimeout(() => {
          timer = null;
          pump();
        }, wait);
        return;
      }
      let to = next;
      let size = 0;
      while (to < d.chunks.length && (to === next || size + d.chunks[to].length <= APPEND_BYTES)) {
        size += d.chunks[to].length;
        to++;
      }
      try {
        buffer.appendBuffer(join(d.chunks, next, to));
        next = to;
        lastAppend = performance.now();
      } catch {
        fail();
      }
    } else if (d.done) {
      source.endOfStream();
    }
  };

  source.addEventListener(
    "sourceopen",
    () => {
      if (detached) return;
      try {
        buffer = source.addSourceBuffer(type);
      } catch {
        return fail();
      }
      buffer.addEventListener("updateend", pump);
      buffer.addEventListener("error", fail);
      pump();
    },
    { once: true }
  );
  d.listeners.add(pump);
  video.src = objectUrl;

  function detach() {
    if (detached) return;
    detached = true;
    clearTimeout(timer);
    d.listeners.delete(pump);
    buffer?.removeEventListener("updateend", pump);
    buffer?.removeEventListener("error", fail);
    URL.revokeObjectURL(objectUrl);
  }
  return detach;
}
