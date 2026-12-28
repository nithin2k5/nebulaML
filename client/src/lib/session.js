// Keeps a signed-in tab signed in.
//
// The access token lasts an hour. The refresh token gets a new one, and works
// once. Pages keep using the token they were given: requests to the API go
// through sessionFetch, which swaps in the newest one and, on a 401, renews it
// and sends the request again. If only signing in helps, the request waits for
// that, so nothing on the page is lost.

const ACCESS = "token", REFRESH = "refresh_token", SIGNED_OUT = "signed_out";
const RENEW_BEFORE = 5 * 60; // seconds left at which a token is renewed ahead of time

let api = "";
let access = null, refresh = null; // this tab's own copies: storage can be blocked or hold another account
let active = false; // someone is signed in here, so a lost session is worth asking about
let renewal = null, waiting = null;
let listener = {};

// Storage throws, rather than returning null, where site data is blocked.
const read = key => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key, value) => {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch { /* The session works in this tab, but ends with it. */ }
};

function claims(jwt) {
  try {
    return JSON.parse(atob(jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
  } catch {
    return {};
  }
}
const secondsLeft = jwt => (claims(jwt).exp || 0) - Date.now() / 1000;
export const sameUser = (a, b) => claims(a).user_id != null && claims(a).user_id === claims(b).user_id;

/** The newest token of the account that *token* belongs to. */
export const freshToken = token => access && sameUser(access, token) ? access : token;
export const savedToken = () => read(ACCESS) || access;
export const current = () => ({ access: access || read(ACCESS), refresh: refresh || read(REFRESH) });
export const canRenew = () => !!(read(REFRESH) || refresh);

function keep(tokens) {
  access = tokens.access_token;
  refresh = tokens.refresh_token || null;
  const saved = read(ACCESS);
  if (saved && !sameUser(saved, access)) return; // another tab signed in with another account
  write(ACCESS, access);
  write(REFRESH, refresh);
}

// A spent refresh token is never sent again: a repeat would end the person's other sessions too.
function forget(token) {
  if (refresh === token) refresh = null;
  if (read(REFRESH) === token) write(REFRESH, null);
}

/** After signing in, here or in another tab. Requests that were waiting continue. */
function resume() {
  waiting?.resolve(access);
  waiting = null;
  listener.onResume?.();
}

export function startSession(tokens) {
  write(ACCESS, null); // the account signing in replaces the saved one
  keep(tokens);
  resume();
}

export function endSession({ everywhere = false } = {}) {
  const user = claims(access || read(ACCESS)).user_id;
  access = refresh = null;
  active = false;
  write(ACCESS, null);
  write(REFRESH, null);
  if (everywhere && user != null) write(SIGNED_OUT, `${user} ${Date.now()}`);
  waiting?.resolve(null);
  waiting = null;
}

/** Someone is on a page that needs an account. */
export function setActive(value) {
  active = value;
}

// One tab at a time: the server takes a refresh token that is used twice for a stolen one.
const alone = work => navigator.locks ? navigator.locks.request("seefold-session", work) : work();

export const isActive = () => active;

/** A new access token, or null if there is none to be had now. `canRenew` then tells whether to try later. */
export function renew(stale) {
  renewal ??= alone(() => exchange(stale)).catch(() => null).finally(() => { renewal = null; });
  return renewal;
}

// What one tab writes to localStorage reaches the others a moment later, so the next tab in line could
// still read the token that was just used up. IndexedDB has no such delay: the last used one is noted there.
function note(mode, work) {
  return new Promise(resolve => {
    try {
      const open = indexedDB.open("seefold", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("session");
      open.onerror = () => resolve(null);
      open.onsuccess = () => {
        const change = open.result.transaction("session", mode);
        const request = work(change.objectStore("session"));
        const done = value => { open.result.close(); resolve(value); };
        change.oncomplete = () => done(request.result);
        change.onabort = () => done(null);
      };
    } catch { resolve(null); }
  });
}
const lastUsed = () => note("readonly", store => store.get("used"));
const markUsed = token => note("readwrite", store => store.put(token, "used"));

async function exchange(stale) {
  const used = await lastUsed();
  for (let i = 0; used && i < 60 && read(REFRESH) === used; i++) await new Promise(resolve => setTimeout(resolve, 50));
  const saved = read(ACCESS), theirs = !!saved && !sameUser(saved, stale);
  if (saved && saved !== stale && !theirs && secondsLeft(saved) > 0) {
    // Another tab was first.
    access = saved;
    refresh = read(REFRESH);
    return access;
  }
  const using = (!theirs && read(REFRESH)) || refresh;
  if (!using) return null;
  if (using === used) { forget(using); return null; }
  const response = await fetch(`${api}/api/auth/refresh`, {
    method: "POST", signal: AbortSignal.timeout(10000),
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refresh_token: using }),
  });
  if (response.status === 401) {
    forget(using);
    return null;
  }
  if (!response.ok) return null;
  const tokens = await response.json();
  await markUsed(using);
  keep(tokens);
  listener.onRenew?.(tokens.user);
  return access;
}

/** Renew ahead of time, so that requests and image addresses rarely meet an expired token. */
export async function keepAlive() {
  if (active && access && secondsLeft(access) < RENEW_BEFORE && canRenew()) await renew(access);
}

function signedInAgain(signal) {
  if (!waiting) {
    waiting = {};
    waiting.promise = new Promise(resolve => { waiting.resolve = resolve; });
    listener.onExpire?.();
  }
  return Promise.race([waiting.promise, new Promise(resolve => signal?.addEventListener("abort", () => resolve(null), { once: true }))]);
}

function install() {
  // Kept on the function, so that a hot reload does not wrap the wrapper.
  const send = window.fetch.original || window.fetch.bind(window);
  async function sessionFetch(input, init) {
    const headers = new Headers(init?.headers);
    const given = headers.get("Authorization")?.match(/^Bearer (.+)/)?.[1];
    if (!given || typeof input !== "string" || !input.startsWith(api)) return send(input, init);
    let token = freshToken(given);
    for (let attempt = 1; ; attempt++) {
      headers.set("Authorization", `Bearer ${token}`);
      const response = await send(input, { ...init, headers });
      if (response.status !== 401 || attempt === 3) return response;
      const next = await renew(token) || (active && !canRenew() ? await signedInAgain(init.signal) : null);
      if (!next || !sameUser(next, token)) return response;
      token = next;
    }
  }
  sessionFetch.original = send;
  window.fetch = sessionFetch;
}

function onStorage({ key, newValue }) {
  if (key === ACCESS && newValue && access && sameUser(newValue, access)) {
    access = newValue;
    resume();
  }
  if (key === REFRESH && newValue && access && sameUser(newValue, access)) refresh = newValue;
  if (key === SIGNED_OUT && newValue && access && newValue.split(" ")[0] === String(claims(access).user_id)) listener.onSignOut?.();
}

/** Connect to the API at *base*. Has to run before the first request. */
export function connect(base) {
  api = base;
  if (typeof window !== "undefined") install();
}

/** onRenew(user), onExpire(), onResume() and onSignOut(). Returns a function that stops listening. */
export function listen(events) {
  listener = events;
  access ??= read(ACCESS);
  refresh ??= read(REFRESH);
  window.addEventListener("storage", onStorage);
  return () => {
    listener = {};
    window.removeEventListener("storage", onStorage);
  };
}
