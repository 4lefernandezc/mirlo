"""Exercise the real equalizer with synthetic PCM in an ephemeral WebKitGTK view."""

from pathlib import Path
import sys

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import GLib, Gtk, WebKit2  # noqa: E402


PLUGIN = Path(__file__).resolve().parents[2] / "app/src-tauri/plugins/equalizer.js"
PAGE = """<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'">
<title>Waiting</title>
<script>
window.onerror = (message) => { document.title = 'Failed ' + message; };
let context, input;
let equalizer;
window.__MIRLO_PLUGINS__ = {
  register(id, plugin) { equalizer = plugin; },
  audio: async () => ({ audioSource: input, audioContext: context }),
};
</script>
<script>__PLUGIN__</script>
<script>
async function check(settings, ratio, count) {
  context = new OfflineAudioContext(1, 4096, 44100);
  input = context.createGain();
  input.connect(context.destination);
  const filters = [450, 1700].map(frequency => ({ type: 'peaking', frequency, Q: 1, gain: 0 }));
  const options = { ...equalizer.defaults, filters };
  await equalizer.start({ getConfig: async () => options });
  equalizer.onConfigChange({...options, ...settings});
  if (equalizer.appliedFilters.length !== count) throw Error('Incorrect filter count');
  const signal = context.createBufferSource();
  signal.buffer = context.createBuffer(1, context.length, context.sampleRate);
  const pcm = signal.buffer.getChannelData(0);
  for (let i = 0; i < pcm.length; i++) pcm[i] = 0.125 * Math.sin(i * 0.1);
  const reference = pcm.slice();
  signal.connect(input);
  signal.start();
  const rendered = (await context.startRendering()).getChannelData(0);
  const error = rendered.reduce((max, sample, i) => Math.max(max, Math.abs(sample - ratio * reference[i])), 0);
  if (!(error < 0.00001)) throw Error('Peak error ' + error);
  equalizer.stop();
  return error;
}
(async () => {
  const errors = [
    await check({}, 1, 2),
    await check({preamp: -6}, 10 ** (-6 / 20), 3),
    await check({preamp: 8, bands: [2,3,4,5,6], bypass: true}, 1, 0),
  ];
  document.title = 'Passed flat / preamp / bypass with peak errors ' + errors.join(', ');
})().catch(error => { document.title = 'Failed ' + error; });
</script>"""


def run_page(page, width=800, height=600):
    # A headless GTK backend can report -1 DPI, yielding a negative CSS viewport.
    Gtk.Settings.get_default().set_property("gtk-xft-dpi", 96 * 1024)
    context = WebKit2.WebContext.new_ephemeral()
    view = WebKit2.WebView.new_with_context(context)
    window = Gtk.Window()
    window.set_default_size(width, height)
    window.add(view)
    result = []

    def on_title_changed(view, _property):
        title = view.get_title() or ""
        if title.startswith(("Passed", "Failed")):
            result.append(title)
            Gtk.main_quit()

    view.connect("notify::title", on_title_changed)
    view.connect("web-process-terminated", lambda *_: Gtk.main_quit())
    GLib.timeout_add_seconds(20, Gtk.main_quit)
    window.show_all()
    view.load_html(page, None)
    Gtk.main()
    window.destroy()
    print(result[0] if result else "No result from WebKitGTK")
    return 0 if result and result[0].startswith("Passed") else 1


if __name__ == "__main__":
    sys.exit(run_page(PAGE.replace("__PLUGIN__", PLUGIN.read_text(encoding="utf-8"))))
