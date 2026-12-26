// Temporary MIRLO_DEV_SRC only. The benchmark injects this file into its
// copy of the bridge. No media is requested from the service.
(() => {
  const mark = kind => window.__TAURI_INTERNALS__.invoke('report_player_state',
    {kind:'benchmark-' + kind, data:{}});

  function silence() {
    // Three minutes of mono 8 kHz PCM. The WAV header and samples are local.
    const bytes = 180 * 8000 * 2;
    const header = new DataView(new ArrayBuffer(44));
    function tag(offset, value) {
      for (const c of value) header.setUint8(offset++, c.charCodeAt(0));
    }
    tag(0, 'RIFF');
    header.setUint32(4, 36 + bytes, true);
    tag(8, 'WAVEfmt ');
    header.setUint32(16, 16, true);
    header.setUint16(20, 1, true);
    header.setUint16(22, 1, true);
    header.setUint32(24, 8000, true);
    header.setUint32(28, 16000, true);
    header.setUint16(32, 2, true);
    header.setUint16(34, 16, true);
    tag(36, 'data');
    header.setUint32(40, bytes, true);
    return new Blob([header, new Uint8Array(bytes)], {type:'audio/wav'});
  }

  async function play() {
    const media = document.createElement('video');
    media.muted = true;
    media.hidden = true;
    const src = URL.createObjectURL(silence());
    media.src = src;
    // Keep the official media elements and player controls unchanged.
    mirloTestMedia = media;
    document.body.appendChild(media);
    const checkpoints = [1, 22, 77, 142];
    media.addEventListener('timeupdate', () => {
      if (!media.paused && window.__MIRLO_PLUGINS__.activeVideo() === media &&
          media.currentTime >= checkpoints[0]) mark('playing-' + checkpoints.shift());
    });
    media.addEventListener('pause', () => mark('paused'));
    window.addEventListener('pagehide', () => URL.revokeObjectURL(src), {once:true});
    await media.play();
  }
  const start = () => play().catch(() => mark('failed'));
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, {once:true});
  else start();
})();
