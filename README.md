# mp3-gallery

Easiest way to host your mp3 collection online — generate a modern static HTML gallery.

## Features

- Clean, responsive design with light/dark themes, SVG icons and self-hosted
  fonts (no external requests besides your audio)
- Fast generation: the collection is listed once and audio files are never
  opened (titles come from file names, so no tag reading over a slow share)
- Cover art from standalone images (`cover.jpg`, `folder.jpg`, a `Cover/`
  subfolder…); album headers and the player are filled with the cover's colour,
  and folders without art get a generated sleeve printed with their name
- Optional cover-art thumbnails (`generate_thumbnails`) — serves downsized
  480px covers for faster loads
- Folders holding several albums are drawn as a stack of sleeves
- Numbered tracklists; track numbers are taken from the file names when present
- Album pages with a header (cover, track count, size, total length) and
  Play / Shuffle / Add to queue / download `.m3u8` playlist buttons
- Library-wide search of every folder and track (`/` to focus)
- Breadcrumb navigation and a "Recently added" row on the home page
- Playback continues while you browse — folder pages load in place
- Sticky player bar with scrubber, volume/mute, shuffle and repeat
  (off / all / one); full-screen player on phones
- Lock-screen, headphone and media-key controls (Media Session API)
- Keyboard shortcuts: Space/K play-pause, ←/→ seek 5 s, Shift+←/→ previous/next,
  M mute, / search, Esc close
- Track lengths are learned in the browser (from playback and a background
  probe of the open page) and cached
- Editable play queue — "play next" / "add to queue" per track, with a slide-out
  drawer to reorder (drag), remove or clear; persists in the browser
- Shareable links to a track (`page.html#play=<file>`)
- Installable to a phone's home screen (web app manifest)
- Light/dark toggle, grid/list toggle for folders, and resume of the last track + position (saved in the
  browser)

## Requirements

- Python 3
- Install dependencies:

```bash
pip install -r requirements.txt
```

## Usage

1. Copy the example config and edit the paths:

```bash
cp config.py.example config.py
```

2. Generate the site:

```bash
python generate.py
```

The generator writes `index.html` (plus one page per subfolder), `search.json`,
`manifest.webmanifest` and the shared assets in `files/` (copied from
`web/files/`) into your configured `html_folder`. Serve that folder with any
static web server and point `public_path` at where the MP3 files are served from.

## Run with Docker Compose

The Docker setup runs two services defined in `docker-compose.yml`:

- `generator` — builds the image from the `Dockerfile`, scans your MP3
  collection (mounted read-only) for audio files and cover images, and writes the
  generated gallery into a shared `site` volume. It regenerates on an interval
  so new music is picked up automatically.
- `web` — an `nginx:alpine` container that serves the generated gallery from
  the shared `site` volume.

The MP3 files themselves are not served by these containers — they stay hosted
on your own server. `PUBLIC_PATH` is the external URL the browser uses to fetch
them.

### 1. Configure

Copy the example environment file and edit it:

```bash
cp .env.example .env
```

Settings in `.env`:

| Variable | Required | Description |
| --- | --- | --- |
| `MP3_DIR` | yes | Path on the host to your MP3 collection. Mounted read-only into the generator. |
| `PUBLIC_PATH` | yes | External URL where those MP3 files are already served (e.g. `https://music.example.com/mp3/`). Folder and file names are appended to it. |
| `PORT` | no | Host port the gallery is exposed on (default `8080`). |
| `REFRESH_INTERVAL` | no | Seconds between regenerations to pick up new music (default `3600`). Use `0` to generate once and exit. |
| `SITE_NAME` | no | Title shown in the browser tab and page header. |
| `SITE_LOGO` | no | Logo/emoji shown before the site name. |
| `GENERATE_THUMBNAILS` | no | `true`/`false` — generate downsized 480px cover thumbnails. |
| `RECENT_COUNT` | no | Albums in the home page's "Recently added" row (default `12`, `0` hides it). |

### 2. Start it

```bash
docker compose up -d --build
```

Open `http://localhost:8080` (or whatever `PORT` you set).

### 3. Operating it

- Regenerate immediately after adding music (instead of waiting for the
  interval):

  ```bash
  docker compose restart generator
  ```

- Follow the generator logs:

  ```bash
  docker compose logs -f generator
  ```

- Stop everything:

  ```bash
  docker compose down
  ```

  Add `-v` to also remove the generated `site` volume.
