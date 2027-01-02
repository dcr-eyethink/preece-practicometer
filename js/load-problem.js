// When saved data can't be loaded, say why, instead of showing an empty list
// that looks as if everything had been lost.
(function () {
  const TIMEOUT_MS = 15000;

  function problem(kind, message) { const e = new Error(message || kind); e.kind = kind; return e; }

  // 'offline', 'signed-out', 'slow' or 'other'
  function kindOf(err) {
    if (err && err.kind) return err.kind;
    const text = [err && err.name, err && err.code, err && err.message].join(' ');
    if (/JWT|PGRST30[0-3]|Not signed in|session.*missing/i.test(text)) return 'signed-out';
    if (!navigator.onLine || /Failed to fetch|NetworkError|Load failed|RetryableFetch|ERR_INTERNET|network/i.test(text)) return 'offline';
    return 'other';
  }

  // Runs a load that needs the user's own account. Without this check a
  // signed-out request "succeeds" with nothing in it.
  async function signedIn(client, load) {
    if (!navigator.onLine) throw problem('offline');
    let timer;
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(problem('slow')), TIMEOUT_MS); });
    const run = async () => {
      const { data, error } = await client.auth.getSession();
      if (error) throw error;
      if (!data.session) throw problem('signed-out');
      return load();
    };
    try { return await Promise.race([run(), late]); } finally { clearTimeout(timer); }
  }

  const cap = s => s[0].toUpperCase() + s.slice(1);
  function describe(err, what) {
    const safe = ' This doesn’t mean anything has been deleted.';
    switch (kindOf(err)) {
      case 'offline': return 'Can’t connect to the internet, so ' + what + ' can’t be shown.' + safe + ' Check your connection, then try again.';
      case 'slow': return cap(what) + ' took too long to load. Your internet connection may be down or very slow.' + safe;
      case 'signed-out': return 'You’ve been signed out, so ' + what + ' can’t be shown.' + safe + ' Sign in again to see everything.';
      default: return cap(what) + ' couldn’t be loaded.' + safe + ' (' + ((err && err.message) || err) + ')';
    }
  }

  // Shows the reason in `host`, with a button that fixes or retries it. Also
  // retries by itself when the connection comes back.
  function show(host, what, err, retry) {
    host.innerHTML = '';
    const box = document.createElement('div'); box.className = 'load-problem'; box.setAttribute('role', 'alert');
    const p = document.createElement('p'); p.textContent = describe(err, what);
    const b = document.createElement('button'); b.className = 'btn';
    const again = () => {
      window.removeEventListener('online', again);
      if (!box.isConnected) return;
      b.disabled = true; b.textContent = 'Trying…';
      retry();
    };
    if (kindOf(err) === 'signed-out') {
      b.textContent = 'Sign in';
      b.addEventListener('click', () => window.confirmLeaving(async () => {
        try { await window.Auth.signOut(); } catch (e) { /* already signed out */ }
        location.reload();
      }, 'signing in again'));
    } else {
      b.textContent = 'Try again';
      b.addEventListener('click', again);
      window.addEventListener('online', again);
    }
    box.append(p, b);
    host.appendChild(box);
  }

  window.LoadProblem = { signedIn, kindOf, describe, show };
})();
