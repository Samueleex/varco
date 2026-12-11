# Frontend · varco

Next.js + React + MapLibre app with an accessibility map of Belluno, Padova, Rovigo, Treviso, Venezia, Verona and
Vicenza. It searches for a start and a destination, computes a route for a profile (wheelchair / limited mobility /
on foot), compares it with the shortest route and lists the obstacles along the way. The interface is in Italian
(default) and English.

On Vercel: project with **Root Directory = `frontend`**.

Routes: `/` is the static landing page (plain HTML/CSS/JS in `public/landing/`, served by a rewrite in
`next.config.mjs`); the app is at `/demo`, and `/demo?citta=<slug>` opens it on a city. The landing's city map comes
from the OpenStreetMap boundaries of Veneto and of the seven municipalities, simplified. Its photo figures come from the
seven cities' pipeline databases (copy of 8 December 2026): 158,722 photos downloaded from Mapillary (shown as
158.000+), 145,270 read by AI 1 and 79,583 analysed by AI 2, the ones uploaded to Supabase.

PWA: the whole site installs as an app that opens on `/demo` (manifest in `app/manifest.ts`, served at
`/manifest.webmanifest`; long-pressing the icon offers the seven cities). Icons: `app/icon.svg`, `app/apple-icon.png`,
`app/favicon.ico` and `public/icons/` (192/512, plus "maskable" ones on white for Android). The service worker
`public/sw.js` is registered by `components/PwaRegister.tsx` in the app and by `public/landing/js/main.js` on the
landing. It always tries the network first and keeps a copy of the pages, Next's scripts and styles, the landing,
the icons and the fonts, so landing and app open without a connection (`public/offline.html` for pages never
visited). Data (Supabase), map tiles, address search and photos are never cached: offline the app says so. When you
change the service worker's logic, bump `VERSION` in `sw.js` so old caches are deleted.

## Running locally

```
cd frontend
cp .env.example .env.local     # fill in the Supabase URL and PUBLISHABLE key
npm install
npm run dev                    # http://localhost:3000
```

On Vercel, set the same two variables in *Settings → Environment Variables*:

| Variable | Value |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | same as `URLSUPABASE` in `backend/.env` |
| `NEXT_PUBLIC_SUPABASE_KEY` | the **publishable** key (`sb_publishable_...`), never the secret one |

## Backend connection

Everything goes through `lib/api.ts`, which calls the Supabase RPC functions (migrations in
`backend/supabase/migrations/`):

- `accessible_route(start_lon, start_lat, end_lon, end_lat, profile)`: called twice, with the chosen profile and
  with `shortest`, to show the comparison. If the two routes are the same, only the first is shown.
- `map_data(min_lon, min_lat, max_lon, max_lat)`: network coloured by score, plus serious obstacles in the visible
  area, from zoom 14 up. It reloads when the map leaves the area already loaded (zooming in inside it does not
  reload). When the map flies to another city, or to your position, the request for the destination starts at
  once: the network arrives during the flight and fades in between zoom 13 and 14.

Supabase stops requests that exceed the maximum time (statement timeout, code `57014`). This happens mostly on the
first request after a pause, when the data is not in memory yet. In that case `accessible_route` is called once
more; if it times out again, a message is shown in the chosen language.

When `backend/api/` is ready, only the two functions in `lib/api.ts` need to change.

## Cities

The cities are in `lib/cities.ts`. Each has the centre the map opens on, its bounding box and a demo route, checked
on Supabase. The bounding boxes of the provincial capitals come from `backend/OrangePI/*/citta.json`.

- **Choosing a city:** from the menu next to the logo. The map moves there and the start and destination are
  cleared if they are in another city.
- **Moving the map:** if you bring the map to another city (dragging or zooming), the menu follows it. Moves made by
  the code (choice from the menu, fitting the route) do not change the city.
- **Page address:** follows the city (`?citta=padova`), so a link opens the right map.
- **Address search:** stays inside the chosen city. "Piazza dei Signori", for example, exists in four cities.
- **Routes:** each city has its own network. With the start and destination in two different cities the backend is
  not called and a notice is shown.
- **Venezia:** the demo route is in Mestre. In the historic centre, bridges with steps sometimes make the wheelchair
  route start more than a kilometre from the chosen point.

To add a city: load it into Supabase (`backend/pipeline/supabase_upload.py`) and add it to `lib/cities.ts`.

## Languages

The interface is in Italian (default) and English, chosen from the menu next to the city menu.

- **Texts:** `lib/i18n.ts`, a plain dictionary with no dependencies: `it`, and `en` with the same keys (TypeScript
  reports any key that is missing). Texts with numbers or names are functions.
- **In components:** `useLang()` / `useT()` from `components/LangProvider.tsx`. Modules outside React (`lib/labels.ts`,
  `lib/nav.ts`, `lib/api.ts`, `lib/geocode.ts`) use `tr()`, which follows the current language.
- **Saving the choice:** in `localStorage` (`varco.lang`) and in the address (`?lang=en`, next to `?citta=`), so a
  link opens in the right language. Without `?lang=` the saved language is used, otherwise Italian.
- **Page:** `<html lang>`, the title and the description follow the language. The first render is always Italian (as
  on the server) and switches right after, so there is no hydration mismatch.
- **Map:** MapLibre reads its texts only when it is created; on a language change `MapView.tsx` updates the titles and
  labels of the controls and markers.
- **Data stays in Italian:** street names, and the obstacle descriptions written by the AI (shown with `lang="it"`, so
  screen readers pronounce them correctly). Descriptions generated from OSM tags follow a fixed pattern and are
  translated (`barrierDescription()`), as are the backend's "no route" reasons (`routeReason()`).
- **Address search** (Nominatim) asks for results in the chosen language; voice guidance uses a voice of the chosen
  language.

### Voice when the device has none in the chosen language

Voice guidance uses the browser's voices (`speechSynthesis`), which are the ones installed in the system. A device
without a voice for the language (for example Windows in Italian with no English voice) would read English with an
Italian accent. In that case the guidance shows a notice and a button to download the app's own voice (`lib/piper.ts`):

- [Piper](https://github.com/rhasspy/piper) (MIT models) run in the browser with ONNX Runtime in WebAssembly, through
  `@mintplex-labs/piper-tts-web`. The library is loaded only when needed, not with the page.
- Voices: `en_GB-jenny_dioco-medium` (63 MB) and `it_IT-riccardo-x_low` (28 MB), set in `lib/i18n.ts`
  (`piperVoice`, `piperMB`).
- The model is downloaded once, only after the button is pressed, and kept in the browser (Origin Private File
  System): on later visits it is loaded without asking.
- Downloads at first use: the model from Hugging Face, the ONNX Runtime WebAssembly from cdnjs and the phonemizer
  from jsDelivr. `onnxruntime-web` is pinned to **1.18.0** because the library loads the WebAssembly of that version:
  update the two together.

## Structure

```
app/              layout, page, styles (globals.css: design tokens)
components/
  VarcoApp.tsx    app state, panel, route cards, journey, obstacle detail
  MapView.tsx     MapLibre: sources and layers, markers, clicks
  Navigation.tsx  step-by-step guidance with your position (or a simulation)
  PlaceField.tsx  address field with suggestions (Nominatim / OpenStreetMap)
  LangProvider.tsx current language, dictionary and language change
  Icon.tsx        icons, logo, score ring
lib/
  api.ts          Supabase calls
  types.ts        response types
  cities.ts       the cities: centre, bounding box, demo route
  i18n.ts         Italian and English texts
  labels.ts       colours, icons, verdict and time calculation
  nav.ts          manoeuvres, distances and voice for the guidance
  geocode.ts      address search and address of a point
```

Base map: OpenFreeMap (Positron style, no key). Address search: Nominatim, limited to the chosen city.

## Rules used in the calculation

- "Serious obstacle" = barrier with severity ≥ 3. Verdict: *Step-free all the way*, *A few minor obstacles* or
  *N serious obstacles* (in Italian: *Tutto in piano*, *Qualche piccolo ostacolo*, *N ostacoli seri*).
- Ring = the route's `avg_score` (0-100).
- Estimated time: wheelchair 1.0 m/s, limited mobility 0.8 m/s, on foot 1.2 m/s (`lib/labels.ts`).
- If `start.distance_m` or `end.distance_m` exceeds 30 m, a notice says the nearest reachable point is far away.
