// Probe the actual player host: navigator.onLine alone misses DNS failures.
(() => {
  const playerUrl = 'https://music.youtube.com/';
  if (window.location.search === '?lang=es') {
    document.documentElement.lang = 'es';
    document.querySelector('h1').textContent = 'Conecta Mirlo a internet';
    document.querySelector('p').textContent =
      'Para escuchar música necesitas conexión a internet. Mirlo volverá a conectarse automáticamente.';
    document.querySelector('a').textContent = 'Volver a intentar';
  }
  let checking = false;

  async function checkConnection() {
    if (checking) return;
    checking = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      await fetch(playerUrl, {
        mode: 'no-cors',
        cache: 'no-store',
        credentials: 'omit',
        signal: controller.signal,
      });
      window.location.replace(playerUrl);
    } catch (_) {
      // Stay on the readable local screen until the next check or manual retry.
    } finally {
      clearTimeout(timeout);
      checking = false;
    }
  }

  window.addEventListener('online', checkConnection);
  setInterval(checkConnection, 15000);
})();
