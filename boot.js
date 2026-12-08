// Notes any typing mistake in settings.js (with its line number) so the app can tell you where to look.
window.__settingsErrors = [];
window.addEventListener("error", (e) => {
  if (e.filename && /settings\.js/.test(e.filename)) window.__settingsErrors.push({ line: e.lineno, message: e.message });
});
