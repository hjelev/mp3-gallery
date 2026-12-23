# Scan a folder and generate HTML files with links to the MP3 files in that folder recursively.

import colorsys
import hashlib
import html
import json
import os
import re
import shutil
import time
import unicodedata
from collections import Counter, namedtuple
from datetime import datetime
from urllib.parse import quote


def url_path(path):
    """Percent-encode a path for safe use in an href (e.g. ``%`` -> ``%25``,
    spaces -> ``%20``), preserving ``/`` separators."""
    return html.escape(quote(path, safe='/'))


def page_href(file_name):
    """Href for an internal page link. The root page (``index.html``) links to
    ``/`` so the home URL stays clean and the server auto-serves index.html;
    other pages keep their (percent-encoded) filename."""
    if file_name == 'index.html':
        return '/'
    return url_path(file_name)

import config

try:
    from PIL import Image
except ImportError:  # pragma: no cover - Pillow only needed for thumbnails
    Image = None


COVERS_SUBDIR = os.path.join('files', 'covers')

# Front-end assets (css/js/icons/fonts) shipped with the generator; copied into
# ``<html_folder>/files`` on every run so the site always matches this code.
ASSETS_SRC = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'web', 'files')

# Longest-edge size (px) for generated cover thumbnails. Matches the largest
# the cover ever renders (the grid "big image" view) scaled for HiDPI displays.
THUMB_MAX_PX = 480

# Standalone cover image extensions, in preference order.
_IMAGE_EXTS = ('jpg', 'jpeg', 'png', 'webp', 'gif')

# Substrings that mark an image as a non-cover scan; never auto-picked as a
# last-resort cover.
_NON_COVER_HINTS = ('back', 'inside', 'booklet', 'spek', 'spectrum',
                    'disc', 'cd', 'tray', 'matrix', 'inlay', 'sticker',
                    'obi', 'rear')

# Audio file extensions to include (lowercase, matched case-insensitively).
# Limited to formats an HTML5 <audio> element can actually play in modern
# browsers, so every listed track is playable rather than a broken link.
AUDIO_EXTS = (
    '.mp3',                              # MPEG audio
    '.m4a', '.m4b', '.aac',             # AAC / ALAC (MP4 container, audiobooks, raw ADTS)
    '.flac',                             # FLAC
    '.ogg', '.oga', '.opus',            # Ogg Vorbis / Opus
    '.wav', '.wave',                     # PCM WAVE
    '.aiff', '.aif', '.aifc',           # AIFF
    '.webm', '.weba',                    # WebM / Matroska audio
)


def _asset_version():
    """Short content hash of the front-end assets, appended as ``?v=`` so
    browsers pick up new css/js/icons right after a regeneration."""
    digest = hashlib.sha1()
    for name in ('style.css', 'audioPlayer.js', 'icons.svg'):
        try:
            with open(os.path.join(ASSETS_SRC, name), 'rb') as fh:
                digest.update(fh.read())
        except OSError:
            pass
    return digest.hexdigest()[:10]


ASSET_VERSION = _asset_version()


def natural_key(name):
    """Sort key that orders embedded numbers numerically, so ``2 Song`` sorts
    before ``10 Song`` (plain string sorting puts ``10`` first)."""
    parts = re.split(r'(\d+)', name.casefold())
    # re.split with a capture group alternates text/number, numbers at odd indexes.
    return [int(p) if i % 2 else p for i, p in enumerate(parts)]


AudioFile = namedtuple('AudioFile', 'name size mtime')


class Folder:
    """One directory of the collection, read once by :func:`scan_folder`.

    Everything later stages need — subfolders, audio files with size/mtime,
    image names and recursive totals — is captured in that single pass, so the
    (often network-mounted) collection is never listed twice.
    """
    __slots__ = ('path', 'rel', 'name', 'mtime', 'parent', 'subdirs', 'audio',
                 'images', 'total_tracks', 'total_bytes', 'page')

    def __init__(self, path, rel, mtime, parent=None):
        self.path = path
        self.rel = rel              # path relative to config.local_path ('' = root)
        self.name = os.path.basename(rel)
        self.mtime = mtime
        self.parent = parent
        self.subdirs = []           # every subfolder, sorted naturally
        self.audio = []             # AudioFile entries directly in this folder
        self.images = []            # image file names directly in this folder
        self.total_tracks = 0       # audio files here and in all descendants
        self.total_bytes = 0
        self.page = None            # generated page name, see assign_pages()

    @property
    def has_audio(self):
        return self.total_tracks > 0

    @property
    def children(self):
        """Subfolders that contain audio (recursively).

        Art-only folders (e.g. a ``Cover`` folder holding just images) are
        skipped so they are never rendered or linked; their art is still reused
        via :func:`find_folder_cover`.
        """
        return [d for d in self.subdirs if d.has_audio]

    @property
    def artist(self):
        """Best guess at the artist: the parent folder's name, for folders at
        least two levels deep (``Artist/Album``). Tags are not read."""
        if self.parent is not None and self.parent.parent is not None:
            return self.parent.name
        return ''


def scan_folder(path, rel='', parent=None, _seen=None):
    """Recursively read ``path`` into a :class:`Folder` tree in one pass."""
    try:
        st = os.stat(path)
    except OSError:
        return Folder(path, rel, 0.0, parent)
    folder = Folder(path, rel, st.st_mtime, parent)

    # Guard against symlink loops (a link pointing back up the tree).
    if _seen is None:
        _seen = set()
    key = (st.st_dev, st.st_ino)
    if key in _seen:
        return folder
    _seen.add(key)

    try:
        entries = list(os.scandir(path))
    except OSError:
        return folder

    for entry in entries:
        try:
            if entry.is_dir():
                sub_rel = os.path.join(rel, entry.name) if rel else entry.name
                folder.subdirs.append(scan_folder(entry.path, sub_rel, folder, _seen))
            elif entry.is_file():
                lower = entry.name.lower()
                if lower.endswith(AUDIO_EXTS):
                    est = entry.stat()
                    folder.audio.append(AudioFile(entry.name, est.st_size, est.st_mtime))
                elif os.path.splitext(lower)[1].lstrip('.') in _IMAGE_EXTS:
                    folder.images.append(entry.name)
        except OSError:
            continue

    folder.subdirs.sort(key=lambda d: natural_key(d.name))
    folder.audio.sort(key=lambda a: natural_key(a.name))
    folder.total_tracks = len(folder.audio) + sum(d.total_tracks for d in folder.subdirs)
    folder.total_bytes = (sum(a.size for a in folder.audio) +
                          sum(d.total_bytes for d in folder.subdirs))
    return folder


def walk(folder):
    """Yield ``folder`` and every audio-bearing descendant, parents first."""
    yield folder
    for child in folder.children:
        yield from walk(child)


def clean_title_from_filename(filename):
    name = os.path.splitext(filename)[0]
    name = name.replace('_', ' ').replace('-', ' ')
    return ' '.join(name.split()).strip() or filename


def split_track_numbers(titles):
    """``[(number, title), ...]`` when the file names carry their own track
    numbers (``01. Angel`` -> ``(1, 'Angel')``), else None.

    Only when every title starts with a number and they strictly increase, so
    songs that merely begin with one (``99 Luftballons``) are left alone.
    """
    if len(titles) < 2:
        return None
    pairs = []
    for title in titles:
        m = re.match(r'(\d{1,3})[.)]?\s+(?=\S)(.+)', title)
        if not m or (pairs and int(m[1]) <= pairs[-1][0]):
            return None
        pairs.append((int(m[1]), m[2]))
    return pairs


# Cyrillic -> Latin for page names. Bulgarian letters follow the official
# Bulgarian transliteration; the rest cover Russian, Ukrainian, Belarusian,
# Serbian and Macedonian names.
CYRILLIC_TO_LATIN = str.maketrans({
    'а': 'a', 'б': 'b', 'в': 'v', 'г': 'g', 'д': 'd', 'е': 'e', 'ж': 'zh',
    'з': 'z', 'и': 'i', 'й': 'y', 'к': 'k', 'л': 'l', 'м': 'm', 'н': 'n',
    'о': 'o', 'п': 'p', 'р': 'r', 'с': 's', 'т': 't', 'у': 'u', 'ф': 'f',
    'х': 'h', 'ц': 'ts', 'ч': 'ch', 'ш': 'sh', 'щ': 'sht', 'ъ': 'a',
    'ь': 'y', 'ю': 'yu', 'я': 'ya', 'ѝ': 'i',
    'ё': 'yo', 'ы': 'y', 'э': 'e',
    'є': 'ye', 'і': 'i', 'ї': 'yi', 'ґ': 'g', 'ў': 'u',
    'ђ': 'dj', 'ј': 'j', 'љ': 'lj', 'њ': 'nj', 'ћ': 'c', 'џ': 'dz',
    'ѓ': 'gj', 'ќ': 'kj', 'ѕ': 'dz',
})


def transliterate(text):
    """Replace Cyrillic letters in lowercase ``text`` with Latin ones."""
    # Compose first: some systems store й as и + a combining breve.
    text = unicodedata.normalize('NFC', text)
    text = re.sub(r'ия\b', 'ia', text)  # София -> sofia, not sofiya
    return text.translate(CYRILLIC_TO_LATIN)


def slugify(name):
    """Turn a folder name into a clean, URL-friendly slug.

    Lowercases, converts Cyrillic to Latin, replaces every run of non-alphanumeric characters (spaces,
    punctuation, etc.) with a single ``-``, and trims leading/trailing dashes so
    the resulting ``.html`` filenames don't need ugly percent-encoding.
    """
    slug = re.sub(r'[^a-z0-9]+', '-', transliterate(name.lower())).strip('-')
    return slug or 'untitled'


def reserve_html_name(slug, generated):
    """Return a unique ``<slug>.html`` name and record it in ``generated``.

    Pages are written flat in one folder, so distinct source folders can slug to
    the same name (e.g. ``Album 1`` and ``Album-1``, or same-named folders under
    different parents). Collisions get a ``-2``, ``-3``, … suffix; ``index.html``
    is reserved for the root page.
    """
    i = 2
    name = f'{slug}.html'
    while name in generated or name == 'index.html':
        name = f'{slug}-{i}.html'
        i += 1
    generated.add(name)
    return name


def assign_pages(root):
    """Give every audio-bearing folder a unique page name; return all names.

    Names are assigned before any page is rendered so any page can link to any
    other (e.g. the home page's "Recently added" shelf). Each folder reserves
    its children's names before descending — the order pages were always
    named in — so existing URLs stay stable. ``statistics.html`` is reserved up
    front so a user folder can never slug to it.
    """
    generated = {'index.html', 'statistics.html'}
    root.page = 'index.html'

    def visit(folder):
        children = folder.children
        for child in children:
            child.page = reserve_html_name(slugify(child.name), generated)
        for child in children:
            visit(child)

    visit(root)
    return generated


def media_url(rel_path):
    """Public URL of a file in the collection (``rel_path`` relative to
    ``local_path``).

    Only the part below ``public_path`` is percent-encoded; encoding the whole
    URL would also mangle its scheme and port (``http%3A//host%3A8080``).
    """
    base = config.public_path
    if not base.endswith('/'):
        base += '/'
    return base + quote(rel_path.replace(os.sep, '/'), safe='/')


def format_elapsed(seconds):
    """Human-readable elapsed run time, e.g. ``3.2 s`` or ``1 min 05 s``."""
    seconds = max(0.0, float(seconds or 0))
    if seconds < 60:
        return f'{seconds:.1f} s'
    minutes, secs = divmod(int(round(seconds)), 60)
    hours, minutes = divmod(minutes, 60)
    if hours:
        return f'{hours} h {minutes:02d} min'
    return f'{minutes} min {secs:02d} s'


def format_filesize(num_bytes):
    """Human-readable byte size, e.g. ``48.3 GB``."""
    size = float(num_bytes or 0)
    for unit in ('B', 'KB', 'MB', 'GB', 'TB'):
        if size < 1024 or unit == 'TB':
            if unit == 'B':
                return f'{int(size)} {unit}'
            return f'{size:.1f} {unit}'
        size /= 1024
    return f'{size:.1f} TB'


def _plural(count, word):
    return f'{count:,} {word}' + ('' if count == 1 else 's')


def folder_summary(folder):
    """Short description of a folder's contents, e.g. ``3 folders, 42 tracks``."""
    parts = []
    if folder.children:
        parts.append(_plural(len(folder.children), 'folder'))
    parts.append(_plural(folder.total_tracks, 'track'))
    return ', '.join(parts)


def _thumb_path(dest_path):
    """Path of the downsized ``<name>_cover_art<ext>`` sibling for a cover."""
    base, ext = os.path.splitext(dest_path)
    return f'{base}_cover_art{ext}'


def _make_thumbnail(dest_path):
    """Create a downsized ``<name>_cover_art<ext>`` sibling of a saved cover.

    Resizes to at most ``THUMB_MAX_PX`` on the longest edge (aspect preserved,
    never upscaled) and returns the thumbnail's basename, or ``None`` if Pillow
    is unavailable or the image can't be processed. An existing thumbnail is
    left untouched (not regenerated).
    """
    base, ext = os.path.splitext(dest_path)
    thumb_path = _thumb_path(dest_path)
    if os.path.exists(thumb_path):
        return os.path.basename(thumb_path)
    if Image is None:
        return None
    try:
        with Image.open(dest_path) as im:
            im.thumbnail((THUMB_MAX_PX, THUMB_MAX_PX))
            if ext.lower() in ('.jpg', '.jpeg') and im.mode in ('RGBA', 'LA', 'P'):
                im = im.convert('RGB')
            im.save(thumb_path)
    except Exception:
        return None
    return os.path.basename(thumb_path)


def _cover_web_path(dest):
    """Web path for a saved cover ``dest``. When ``generate_thumbnails`` is
    enabled, generate (once) a downsized ``_cover_art`` thumbnail, drop the
    full-size original, and publish only the thumbnail."""
    fname = os.path.basename(dest)
    if getattr(config, 'generate_thumbnails', False):
        thumb = _make_thumbnail(dest)
        if thumb and thumb != fname:
            fname = thumb
            # The full-size original is only needed as a thumbnail source.
            try:
                os.remove(dest)
            except OSError:
                pass
    return f'{COVERS_SUBDIR.replace(os.sep, "/")}/{fname}'


def _thumbnail_only():
    """True when thumbnails are generated and full-size covers are not kept."""
    return getattr(config, 'generate_thumbnails', False) and Image is not None


def _save_cover_file(src_path, covers_dir):
    """Copy a standalone image file into covers_dir, return its web path or None."""
    if not src_path:
        return None
    ext = os.path.splitext(src_path)[1].lstrip('.').lower() or 'jpg'
    digest = hashlib.sha1(os.path.abspath(src_path).encode('utf-8')).hexdigest()[:16]
    fname = f'{digest}.{ext}'
    dest = os.path.join(covers_dir, fname)
    if _thumbnail_only() and os.path.exists(_thumb_path(dest)):
        return _cover_web_path(dest)
    if not os.path.exists(dest):
        try:
            with open(src_path, 'rb') as src, open(dest, 'wb') as fh:
                fh.write(src.read())
        except OSError:
            return None
    return _cover_web_path(dest)


def _best_cover_in_dir(folder):
    """Return the abs path to the best standalone cover image directly in a
    single folder, or None.

    Only known cover-style filenames are considered so that incidental images
    (back/inside/booklet/spectrum scans) are never picked.
    """
    # Index images by (lowercase stem, lowercase ext) for quick lookup.
    images = []
    for name in folder.images:
        stem, ext = os.path.splitext(name)
        images.append((stem.lower(), ext.lstrip('.').lower(), name))

    if not images:
        return None

    folder_stem = os.path.basename(os.path.normpath(folder.path)).lower()

    # Predicates in priority order; first matching group wins.
    matchers = [
        lambda s: s == 'cover',
        lambda s: s == 'folder',
        lambda s: s == 'front',
        lambda s: s.startswith('albumart') and 'large' in s,
        lambda s: s.startswith('albumart'),
        lambda s: s == 'album',
        lambda s: s == folder_stem,
    ]

    for matches in matchers:
        candidates = [img for img in images if matches(img[0])]
        if candidates:
            # Tie-break by extension preference order.
            candidates.sort(key=lambda img: _IMAGE_EXTS.index(img[1]))
            return os.path.join(folder.path, candidates[0][2])

    # Last resort: any image whose name isn't an obvious non-cover scan, so art
    # is found regardless of how it's named.
    leftovers = [img for img in images
                 if not any(h in img[0] for h in _NON_COVER_HINTS)]
    if leftovers:
        leftovers.sort(key=lambda img: (_IMAGE_EXTS.index(img[1]), img[0]))
        return os.path.join(folder.path, leftovers[0][2])
    return None


def find_folder_cover(folder):
    """Return the abs path to the best cover image for this folder, or None.

    Looks in the folder itself first, then falls back to any art-only
    subfolder (e.g. a ``Cover`` folder that holds only images and no audio),
    so cover art is reused even though such folders are not listed.
    """
    cover = _best_cover_in_dir(folder)
    if cover:
        return cover
    for sub in folder.subdirs:
        if sub.has_audio:
            continue
        cover = _best_cover_in_dir(sub)
        if cover:
            return cover
    return None


_cover_memo = {}


def folder_cover(folder, covers_dir):
    """Web URL of the folder's cover art, or None.

    Uses the folder's own art, else its parent's (not the root's), so the
    ``Disc 1``/``Disc 2`` folders of an album share the album's cover.
    Memoised: each folder is asked several times (its page, its card in the
    parent, the "Recently added" shelf and the search index).
    """
    if folder.path not in _cover_memo:
        cover = _save_cover_file(find_folder_cover(folder), covers_dir)
        if not cover and folder.parent is not None and folder.parent.parent is not None:
            cover = _save_cover_file(find_folder_cover(folder.parent), covers_dir)
        _cover_memo[folder.path] = cover
    return _cover_memo[folder.path]


def resolve_folder_cover(folder, covers_dir):
    """Return the best cover web URL for a folder's card, or None.

    Resolution order:
      1. A standalone cover image in this folder (or an art-only subfolder),
         via :func:`folder_cover`.
      2. Recurse into the first (sorted) subfolder that contains audio, so a
         folder holding only subfolders inherits art from the first one — even
         when it lives several levels deep.

    Embedded track art is intentionally not read — opening every audio file is
    by far the slowest part of generation, especially over a network share.
    """
    cover_url = folder_cover(folder, covers_dir)
    if cover_url:
        return cover_url
    for child in folder.children:
        cover_url = resolve_folder_cover(child, covers_dir)
        if cover_url:
            return cover_url
    return None


_accent_memo = {}


def cover_accent(cover_url):
    """``"<hue> <saturation>"`` of the most vivid colour in a cover, or None.

    Used to tint album pages and the player bar. Pixels are bucketed by hue and
    weighted by saturation × brightness so vivid colours beat greys, blacks and
    whites; mostly-greyscale art returns None (the default accent is kept).
    """
    if not cover_url or Image is None:
        return None
    if cover_url in _accent_memo:
        return _accent_memo[cover_url]

    accent = None
    try:
        with Image.open(os.path.join(config.html_folder, cover_url)) as im:
            im.draft('RGB', (64, 64))   # fast JPEG downscale while decoding
            im = im.convert('RGB')
            im.thumbnail((48, 48))
            data = im.tobytes()
        pixels = list(zip(data[0::3], data[1::3], data[2::3]))
    except Exception:
        pixels = []

    weights = [0.0] * 36
    sats = [0.0] * 36
    for r, g, b in pixels:
        h, s, v = colorsys.rgb_to_hsv(r / 255, g / 255, b / 255)
        if s < 0.2 or v < 0.2:
            continue
        w = s * v
        bucket = int(h * 36) % 36
        weights[bucket] += w
        sats[bucket] += s * w
    if pixels and max(weights) >= len(pixels) * 0.03:
        best = max(range(36), key=lambda i: weights[i])
        hue = round((best + 0.5) * 10)
        sat = min(85, max(40, round(sats[best] / weights[best] * 100)))
        accent = f'{hue} {sat}'

    _accent_memo[cover_url] = accent
    return accent


def accent_attrs(accent):
    """``data-accent`` + CSS variables that retint an element (see style.css)."""
    if not accent:
        return ''
    hue, sat = accent.split()
    return f' data-accent="{accent}" style="--hue:{hue};--sat:{sat}%"'


def icon(name):
    """Inline reference to a symbol in the ``files/icons.svg`` sprite."""
    return (f'<svg class="i" aria-hidden="true">'
            f'<use href="files/icons.svg?v={ASSET_VERSION}#{name}"></use></svg>')


def placeholder_html(name):
    """Generated stand-in cover: a flat sleeve in a colour seeded by ``name``,
    printed with the name (or just its initials at thumbnail size, see .ph in
    style.css), so every art-less folder gets a stable, distinct tile."""
    hue = int(hashlib.sha1(name.encode('utf-8', 'replace')).hexdigest()[:4], 16) % 360
    initials = ''.join(w[0] for w in re.findall(r'\w+', name)[:2]).upper()
    return (f'<span class="ph" style="--ph-h:{hue}" aria-hidden="true">'
            f'<span class="ph-name">{html.escape(name.replace("_", " "))}</span>'
            f'<span class="ph-initials">{html.escape(initials)}</span></span>')


def cover_html(cover_url, name):
    if cover_url:
        return f'<img src="{url_path(cover_url)}" alt="" loading="lazy" decoding="async">'
    return placeholder_html(name)


def crumbs_html(trail):
    """Breadcrumb trail from ``[(label, page_file), ...]``, root first; the
    last entry is the current page."""
    parts = []
    last = len(trail) - 1
    for i, (label, page) in enumerate(trail):
        text = f'<span class="crumb-text">{html.escape(label)}</span>'
        if i == 0:
            text = f'<span class="site-logo">{html.escape(config.site_logo)}</span>' + text
        else:
            parts.append(f'<span class="crumb-sep">{icon("chevron-right")}</span>')
        if i == last:
            parts.append(f'<span class="crumb current" aria-current="page">{text}</span>')
        else:
            parts.append(f'<a class="crumb" href="{page_href(page)}">{text}</a>')
    return ''.join(parts)


def trail_for(folder):
    chain = []
    while folder is not None:
        chain.append(folder)
        folder = folder.parent
    chain.reverse()
    return [(config.site_name, 'index.html')] + [(f.name, f.page) for f in chain[1:]]


# Applies the saved theme/layout before first paint (audioPlayer.js loads last).
_HEAD_SCRIPT = (
    "(function(){var r=document.documentElement;r.classList.add('js');"
    "try{var s=localStorage,t=s.getItem('mp3gallery:theme');"
    "r.setAttribute('data-theme',t==='dark'||t==='light'?t:"
    "(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'));"
    "if(s.getItem('mp3gallery:layout')==='list')r.setAttribute('data-layout','list');"
    "}catch(e){}})();"
)


def page_html(title, trail, main_html, footer_text, main_title='', accent=None):
    """Full document shared by every page.

    ``#crumbs``, ``#main`` and ``#footer`` are what audioPlayer.js swaps when
    navigating in place; everything else (top bar, player, queue) persists
    across navigation so playback never stops.
    """
    v = ASSET_VERSION
    return f"""<!DOCTYPE html>
<html lang="en" data-layout="grid" data-icons="files/icons.svg?v={v}">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
    <title>{html.escape(title)}</title>
    <meta name="theme-color" content="#1c1f21">
    <script>{_HEAD_SCRIPT}</script>
    <link rel="stylesheet" href="files/style.css?v={v}">
    <link rel="icon" href="files/favicon.svg?v={v}" type="image/svg+xml">
    <link rel="apple-touch-icon" href="files/icon-180.png">
    <link rel="manifest" href="manifest.webmanifest">
</head>
<body>
    <header class="topbar">
        <div class="topbar-inner">
            <nav id="crumbs" class="crumbs" aria-label="Breadcrumb">{crumbs_html(trail)}</nav>
            <div class="topbar-actions">
                <label class="search-wrap">
                    {icon('search')}
                    <input id="search" type="search" class="search-input" placeholder="Search library…" aria-label="Search library" autocomplete="off" aria-controls="searchResults">
                    <kbd class="search-kbd" aria-hidden="true">/</kbd>
                </label>
                <button id="layoutToggle" type="button" class="icon-btn" title="Toggle layout" aria-label="Toggle layout">{icon('list')}</button>
                <button id="themeToggle" type="button" class="icon-btn" title="Toggle theme" aria-label="Toggle theme">{icon('moon')}</button>
            </div>
        </div>
        <div id="searchResults" class="search-results" hidden></div>
    </header>
    <main id="main" class="container page" tabindex="-1" data-title="{html.escape(main_title)}"{accent_attrs(accent)}>
{main_html}
    </main>
    <footer id="footer" class="footer"><span class="muted">{html.escape(footer_text)}</span></footer>
{player_bar_html()}
</body>
</html>
"""


def hero_html(folder, covers_dir):
    """Album header: big cover, name, counts and play/shuffle/queue actions."""
    cover = folder_cover(folder, covers_dir)
    kicker = ''
    if folder.artist:
        kicker = (f'<a class="hero-kicker" href="{page_href(folder.parent.page)}">'
                  f'{html.escape(folder.artist)}</a>')
    size = sum(a.size for a in folder.audio)
    name = folder.name or config.site_name
    return f"""
        <section class="hero">
            <div class="hero-cover">{cover_html(cover, name)}</div>
            <div class="hero-info">
                {kicker}
                <h2 class="hero-title">{html.escape(name)}</h2>
                <p class="hero-meta"><span>{_plural(len(folder.audio), 'track')}</span><span>{format_filesize(size)}</span><span id="heroDuration" hidden></span></p>
                <div class="hero-actions">
                    <button type="button" class="btn btn-primary" data-action="play-all">{icon('play')}<span>Play</span></button>
                    <button type="button" class="btn" data-action="shuffle-all">{icon('shuffle')}<span>Shuffle</span></button>
                    <button type="button" class="btn btn-icon" data-action="queue-all" title="Add folder to queue" aria-label="Add folder to queue">{icon('folder-plus')}</button>
                    <button type="button" class="btn btn-icon" data-action="m3u" title="Download playlist (.m3u8)" aria-label="Download playlist">{icon('playlist')}</button>
                </div>
            </div>
        </section>"""


def page_head_html(folder):
    """Simple header for folders that only hold subfolders (e.g. an artist)."""
    return f"""
        <div class="page-head">
            <h2 class="page-title">{html.escape(folder.name)}</h2>
            <p class="page-meta">{html.escape(folder_summary(folder))}</p>
        </div>"""


def recent_albums(root, limit):
    """The ``limit`` most recently added folders that hold tracks directly,
    newest first — by the folder's own or its newest file's modification time."""
    albums = [f for f in walk(root) if f.audio and f is not root]
    albums.sort(key=lambda f: max([f.mtime] + [a.mtime for a in f.audio]), reverse=True)
    return albums[:limit]


def recent_shelf_html(albums, covers_dir):
    cards = ''
    for album in albums:
        cards += (
            '<li class="shelf-item">'
            f'<a href="{page_href(album.page)}">'
            f'<span class="shelf-cover">{cover_html(folder_cover(album, covers_dir), album.name)}</span>'
            f'<span class="shelf-name">{html.escape(album.name)}</span>'
            f'<span class="shelf-sub">{html.escape(album.artist)}</span>'
            '</a></li>'
        )
    return f"""
        <section class="shelf" aria-label="Recently added">
            <h2 class="section-title">Recently added</h2>
            <ul class="shelf-list">{cards}</ul>
        </section>
        <h2 class="section-title">Library</h2>"""


def generate_folders_html(folders, covers_dir):
    folders_html = ''
    for folder in folders:
        safe = html.escape(folder.name)
        stack = ' stack' if len(folder.children) > 1 else ''
        cover = cover_html(resolve_folder_cover(folder, covers_dir), folder.name)
        folders_html += (
            f'<li class="folder-row{stack}" data-title="{safe}">'
            f'<a href="{page_href(folder.page)}">'
            f'<span class="folder-cover">{cover}</span>'
            '<span class="folder-meta">'
            f'<span class="folder-name">{safe}</span>'
            f'<span class="folder-sub">{html.escape(folder_summary(folder))}</span>'
            '</span>'
            '</a></li>\n'
        )
    return folders_html


def generate_mp3_html(folder, covers_dir):
    cover = folder_cover(folder, covers_dir)
    accent = cover_accent(cover) or ''
    artist = html.escape(folder.artist)
    album = html.escape(folder.name)
    actions = (
        f'<button class="track-action play-next" title="Play next" aria-label="Play next">{icon("play-next")}</button>'
        f'<button class="track-action add-queue" title="Add to queue" aria-label="Add to queue">{icon("add-queue")}</button>'
        f'<button class="track-action share-track" title="Copy link" aria-label="Copy link to track">{icon("link")}</button>'
    )

    titles = [clean_title_from_filename(a.name) for a in folder.audio]
    numbered = split_track_numbers(titles)
    mp3_html = ''
    for index, audio in enumerate(folder.audio, start=1):
        rel = os.path.join(folder.rel, audio.name) if folder.rel else audio.name
        src = html.escape(media_url(rel))
        title = html.escape(titles[index - 1])
        number, label = numbered[index - 1] if numbered else (index, titles[index - 1])

        mp3_html += f"""
        <li class="track" tabindex="0" data-src="{src}" data-title="{title}" data-artist="{artist}" data-album="{album}" data-cover="{url_path(cover or '')}" data-accent="{accent}">
            <span class="track-index">{number}</span>
            <span class="track-title">{html.escape(label)}</span>
            <span class="track-actions">{actions}<a class="track-action track-download" href="{src}" download title="Download" aria-label="Download">{icon("download")}</a></span>
            <span class="track-size">{format_filesize(audio.size)}</span>
            <span class="track-duration"></span>
        </li>"""
    return mp3_html


def player_bar_html():
    """The sticky player bar, queue panel and dialogs, plus the player script.

    Part of the persistent page chrome (see :func:`page_html`), so the player
    keeps playing while audioPlayer.js swaps page content in place.
    """
    return f"""
    <div id="playerBar" class="player-bar">
        <audio id="player" preload="metadata"></audio>
        <button id="pbCollapse" type="button" class="icon-btn pb-collapse" title="Close player" aria-label="Close player">{icon('chevron-down')}</button>
        <div id="pbNow" class="pb-now">
            <span class="pb-cover">{icon('music')}<img id="pbCover" alt=""></span>
            <span class="pb-meta">
                <span id="pbTitle" class="pb-title">Nothing playing</span>
                <span id="pbArtist" class="pb-artist"></span>
            </span>
        </div>
        <div class="pb-controls">
            <button id="shuffleButton" class="icon-btn" title="Shuffle" aria-label="Shuffle" aria-pressed="false">{icon('shuffle')}</button>
            <button id="prevButton" class="icon-btn" title="Previous (Shift+←)" aria-label="Previous">{icon('prev')}</button>
            <button id="playButton" class="icon-btn play" title="Play/Pause (Space)" aria-label="Play/Pause">{icon('play')}</button>
            <button id="nextButton" class="icon-btn" title="Next (Shift+→)" aria-label="Next">{icon('next')}</button>
            <button id="repeatButton" class="icon-btn" title="Repeat: off" aria-label="Repeat">{icon('repeat')}</button>
            <button id="queueButton" class="icon-btn" title="Queue" aria-label="Queue">{icon('queue')}</button>
        </div>
        <div class="pb-progress">
            <span id="pbCurrent" class="pb-time">0:00</span>
            <input id="seek" class="seek" type="range" min="0" max="100" value="0" step="0.1" aria-label="Seek">
            <span id="pbDuration" class="pb-time">0:00</span>
        </div>
        <div class="pb-volume">
            <button id="muteButton" class="icon-btn vol-btn" title="Mute (M)" aria-label="Mute">{icon('volume')}</button>
            <input id="volume" class="volume" type="range" min="0" max="1" value="1" step="0.01" aria-label="Volume">
        </div>
    </div>
    <div id="queueBackdrop" class="queue-backdrop" hidden></div>
    <aside id="queuePanel" class="queue-panel" hidden aria-label="Play queue">
        <div class="queue-head">
            <span class="queue-title">Up Next</span>
            <button id="queueClear" class="queue-clear" title="Clear queue">Clear</button>
            <button id="queueClose" class="icon-btn" title="Close" aria-label="Close queue">{icon('x')}</button>
        </div>
        <ul id="queueList" class="queue-list"></ul>
    </aside>
    <div id="queueDialogBackdrop" class="modal-backdrop" hidden></div>
    <div id="queueDialog" class="modal" role="dialog" aria-modal="true" aria-labelledby="queueDialogTitle" hidden>
        <p id="queueDialogTitle" class="modal-title">A queue is already playing</p>
        <p class="modal-text">Keep the current queue, or replace it?</p>
        <div class="modal-actions">
            <button id="qdAddSong" class="modal-btn">Keep queue, add this song</button>
            <button id="qdAddFolder" class="modal-btn">Keep queue, add whole folder</button>
            <button id="qdReplace" class="modal-btn">Replace queue with this folder</button>
            <button id="qdCancel" class="modal-btn modal-btn-ghost">Cancel</button>
        </div>
    </div>
    <script src="files/audioPlayer.js?v={ASSET_VERSION}"></script>"""


def folder_footer_text(folder):
    stats = []
    if folder.parent is None:
        stats.append(f'{folder.total_tracks} audio files in {len(folder.children)} folders')
    if folder.audio:
        stats.append(f'{len(folder.audio)} audio files in this folder')
    if folder.children and folder.parent is not None:
        stats.append(f'{len(folder.children)} folders')
    return ', '.join(stats)


def statistics_link_html():
    """Special home-page entry (last in the list) linking to the stats page."""
    return (
        '<li class="folder-row stat-link" data-title="Statistics">'
        f'<a href="{page_href("statistics.html")}">'
        f'<span class="folder-cover"><span class="ph ph-icon">{icon("chart")}</span></span>'
        '<span class="folder-meta">'
        '<span class="folder-name">Statistics</span>'
        '<span class="folder-sub">Collection overview</span>'
        '</span>'
        '</a></li>\n'
    )


def folder_page_html(folder, covers_dir, recent=None):
    is_root = folder.parent is None
    accent = cover_accent(folder_cover(folder, covers_dir)) if folder.audio and not is_root else None

    body = ''
    if is_root:
        pass  # the home page leads with the shelf and library, not an album header
    elif folder.audio:
        body += hero_html(folder, covers_dir)
    else:
        body += page_head_html(folder)
    if recent:
        body += recent_shelf_html(recent, covers_dir)
    if folder.children or is_root:
        body += '\n        <ul class="folder-list">\n'
        body += generate_folders_html(folder.children, covers_dir)
        if is_root:
            body += statistics_link_html()
        body += '        </ul>'
    if folder.audio:
        body += f'\n        <ul class="track-list">{generate_mp3_html(folder, covers_dir)}\n        </ul>'

    title = config.site_name if is_root else f'{folder.name} · {config.site_name}'
    return page_html(title, trail_for(folder), body, folder_footer_text(folder),
                     main_title=folder.name or config.site_name, accent=accent)


def build_search_index(root, covers_dir):
    """Compact library index for the client-side search (``search.json``).

    ``folders`` rows are ``[name, page, parent_index, cover, accent]`` in
    parent-first order; ``tracks`` rows are ``[folder_index, file_name]``. The
    browser rebuilds titles and URLs from these exactly as the generator does,
    which keeps the file small (no per-track URLs).
    """
    folders, tracks = [], []
    index_of = {}
    for folder in walk(root):
        index_of[folder.path] = len(folders)
        parent = index_of[folder.parent.path] if folder.parent is not None else -1
        cover = folder_cover(folder, covers_dir) or ''
        folders.append([folder.name, folder.page, parent, cover, cover_accent(cover) or ''])
        for audio in folder.audio:
            tracks.append([index_of[folder.path], audio.name])
    return {'base': media_url(''), 'folders': folders, 'tracks': tracks}


def manifest_json():
    """Web app manifest, so the gallery can be installed to a phone's home screen."""
    return {
        'name': config.site_name,
        'short_name': config.site_name,
        'start_url': './',
        'scope': './',
        'display': 'standalone',
        'background_color': '#1c1f21',
        'theme_color': '#1c1f21',
        'icons': [
            {'src': 'files/icon-192.png', 'sizes': '192x192', 'type': 'image/png'},
            {'src': 'files/icon-512.png', 'sizes': '512x512', 'type': 'image/png'},
            {'src': 'files/icon-maskable-512.png', 'sizes': '512x512', 'type': 'image/png',
             'purpose': 'maskable'},
        ],
    }


def collect_stats(root):
    """Collection-wide statistics for the stats page, from the scanned tree.

    Only filesystem-derived facts are tracked (no tag reads).
    """
    stats = {
        'tracks': root.total_tracks,
        'albums': 0,            # folders directly containing audio
        'total_bytes': root.total_bytes,
        'formats': Counter(),   # by file extension
    }
    for folder in walk(root):
        if folder.audio:
            stats['albums'] += 1
        for audio in folder.audio:
            ext = os.path.splitext(audio.name)[1].lstrip('.').lower()
            if ext:
                stats['formats'][ext] += 1
    return stats


def _bar_chart(counter, limit=10, value_fmt=None):
    """Render a pure-CSS horizontal bar chart from a Counter (top ``limit``)."""
    items = counter.most_common(limit)
    if not items:
        return '<p class="stat-empty muted">No data available.</p>'
    top = items[0][1] or 1
    rows = ''
    for label, count in items:
        pct = max(2, round(count / top * 100))
        shown = value_fmt(count) if value_fmt else str(count)
        rows += (
            '<div class="bar-row">'
            f'<span class="bar-label" title="{html.escape(str(label))}">{html.escape(str(label))}</span>'
            '<span class="bar-track">'
            f'<span class="bar-fill" style="width:{pct}%"></span>'
            '</span>'
            f'<span class="bar-value">{html.escape(shown)}</span>'
            '</div>\n'
        )
    return f'<div class="stat-bars">{rows}</div>'


def statistics_page_html(stats, generated_at=None, elapsed_seconds=0):
    """Build the standalone Statistics page from a collected ``stats`` dict.

    ``generated_at`` is a ``datetime`` for when the site was built and
    ``elapsed_seconds`` how long the build took.
    """
    tracks = stats['tracks']

    timestamp = generated_at.strftime('%Y-%m-%d %H:%M:%S') if generated_at else '—'

    body = f"""
        <div class="stats">
            <h2 class="stat-lead">{_plural(tracks, 'track')} in {_plural(stats['albums'], 'album')}, {format_filesize(stats['total_bytes'])}</h2>
            <section>
                <h3 class="stat-heading">Formats</h3>
                {_bar_chart(stats['formats'], limit=12)}
            </section>
            <p class="muted">Gallery generated {html.escape(timestamp)} in {html.escape(format_elapsed(elapsed_seconds))}.</p>
        </div>"""

    trail = [(config.site_name, 'index.html'), ('Statistics', 'statistics.html')]
    return page_html(f'Statistics · {config.site_name}', trail, body,
                     '', main_title='Statistics')


def save_html(html_text, html_folder, file_name='index.html'):
    with open(os.path.join(html_folder, file_name), 'w', encoding='utf-8', errors='replace') as f:
        f.write(html_text)


def save_json(data, html_folder, file_name):
    with open(os.path.join(html_folder, file_name), 'w', encoding='utf-8', errors='replace') as f:
        json.dump(data, f, ensure_ascii=False, separators=(',', ':'))


def sync_assets(html_folder):
    """Copy the bundled front-end assets into ``<html_folder>/files``.

    Skipped when the output folder *is* the source (generating into ``web/``).
    Generated covers are never touched.
    """
    dest = os.path.join(html_folder, 'files')
    if os.path.realpath(dest) == os.path.realpath(ASSETS_SRC):
        return
    shutil.copytree(ASSETS_SRC, dest, dirs_exist_ok=True,
                    ignore=shutil.ignore_patterns('covers'))


def prune_orphaned_html(html_folder, generated):
    """Delete top-level .html files in html_folder that this run didn't write.

    Folders renamed or removed from the source leave stale pages behind (each
    folder maps to ``<folder>.html``); without this they'd accumulate forever.
    Only the flat html files written by :func:`save_html` are considered, so the
    ``files/`` assets and cover images are untouched.
    """
    removed = []
    for name in os.listdir(html_folder):
        if not name.endswith('.html') or name in generated:
            continue
        path = os.path.join(html_folder, name)
        if os.path.isfile(path):
            os.remove(path)
            removed.append(name)
    return removed


def main():
    start = time.monotonic()
    html_folder = config.html_folder
    covers_dir = os.path.join(html_folder, COVERS_SUBDIR)
    os.makedirs(covers_dir, exist_ok=True)
    sync_assets(html_folder)

    root = scan_folder(config.local_path)
    generated = assign_pages(root)

    recent_count = int(getattr(config, 'recent_count', 12) or 0)
    recent = recent_albums(root, recent_count) if recent_count > 0 else []

    for folder in walk(root):
        page = folder_page_html(folder, covers_dir, recent if folder is root else None)
        save_html(page, html_folder, folder.page)

    save_json(build_search_index(root, covers_dir), html_folder, 'search.json')
    save_json(manifest_json(), html_folder, 'manifest.webmanifest')

    elapsed = time.monotonic() - start
    save_html(statistics_page_html(collect_stats(root), datetime.now(), elapsed),
              html_folder, 'statistics.html')
    removed = prune_orphaned_html(html_folder, generated)
    if removed:
        print(f'Removed {len(removed)} orphaned HTML file(s): ' + ', '.join(sorted(removed)))


if __name__ == '__main__':
    main()
