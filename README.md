# ABrain Android

Android port of the [ABrain](../ABrain) mind-mapping desktop application.

Built with [Capacitor](https://capacitorjs.com/) wrapping the same HTML/JS/CSS frontend used by the desktop app.

## Architecture

- **Frontend** (`www/`): shared HTML/CSS/JS from the desktop app — unchanged
- **Platform bridge** (`www/js/android-api.js`): replaces `window.pywebview.api` with Capacitor-based implementations
- **Native shell**: Capacitor + Android (Kotlin)

All file storage uses `@capacitor/filesystem` (private app data directory).  
Exports use `@capacitor/share` (system share sheet).  
URL opening uses `@capacitor/browser`.

## ⚠️  Keeping in sync with the desktop app

The files in `www/js/` (except `android-api.js`) and `www/css/style.css` are **direct copies** of `ui/js/` and `ui/css/style.css` from the ABrain desktop repo.

**Whenever the desktop app gains a new feature**, the corresponding JS/CSS files must be copied here too, and any new `window.pywebview.api.*` calls must be implemented in `android-api.js`.

**Whenever this app gains a new feature**, the equivalent logic must be ported back to `api.py` in the desktop repo.

## Requirements

- Node.js 18+
- Android Studio (for building / deploying)
- Android SDK (API 22+)

## Development Setup

```bash
npm install
npx cap add android    # first time only
npx cap sync           # after any change to www/
npx cap open android   # open in Android Studio
```

Then build and run from Android Studio, or use:

```bash
npx cap run android
```

## Known limitations (v1.0)

- **Touch context menu**: right-click (long-press) not yet implemented — context menu is not accessible via touch
- **File attachments**: `pick_file()` returns null; attaching local files is not supported
- **Open data folder**: no-op (not applicable on Android)
- **Calendar recurrence**: ICS RRULE expansion not implemented — only non-recurring events appear
