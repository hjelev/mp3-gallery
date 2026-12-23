// audioPlayer.js — sticky player and queue, library search, in-place page
// navigation (playback never stops), media keys, keyboard shortcuts, track
// durations, theme/layout and resume.
(function () {
    'use strict';

    var THEME_KEY = 'mp3gallery:theme';
    var LAYOUT_KEY = 'mp3gallery:layout';
    var RESUME_KEY = 'mp3gallery:resume';
    var QUEUE_KEY = 'mp3gallery:queue';
    var VOLUME_KEY = 'mp3gallery:volume';
    var MODES_KEY = 'mp3gallery:modes';
    var DURATIONS_KEY = 'mp3gallery:durations';

    var root = document.documentElement;
    var ICONS = root.getAttribute('data-icons') || 'files/icons.svg';

    function $(id) { return document.getElementById(id); }
    function $$(sel, scope) { return Array.prototype.slice.call((scope || document).querySelectorAll(sel)); }

    function lsGet(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
    function lsSet(key, value) { try { localStorage.setItem(key, value); } catch (e) {} }
    function lsJSON(key) { try { return JSON.parse(lsGet(key) || 'null'); } catch (e) { return null; } }

    function svgIcon(name) {
        var NS = 'http://www.w3.org/2000/svg';
        var svg = document.createElementNS(NS, 'svg');
        svg.setAttribute('class', 'i');
        svg.setAttribute('aria-hidden', 'true');
        var use = document.createElementNS(NS, 'use');
        use.setAttribute('href', ICONS + '#' + name);
        svg.appendChild(use);
        return svg;
    }

    function setIcon(el, name) {
        var use = el && el.querySelector('use');
        if (use) use.setAttribute('href', ICONS + '#' + name);
    }

    function el(tag, className, text) {
        var node = document.createElement(tag);
        if (className) node.className = className;
        if (text) node.textContent = text;
        return node;
    }

    /* ---------- Theme (the inline head script already applied it) ---------- */
    var themeToggle = $('themeToggle');

    function applyTheme(theme) {
        root.setAttribute('data-theme', theme);
        setIcon(themeToggle, theme === 'dark' ? 'sun' : 'moon');
    }

    var savedTheme = lsGet(THEME_KEY);
    if (savedTheme === 'dark' || savedTheme === 'light') applyTheme(savedTheme);
    else applyTheme(window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');

    if (themeToggle) themeToggle.addEventListener('click', function () {
        var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
        applyTheme(next);
        lsSet(THEME_KEY, next);
    });

    /* ---------- Layout (grid unless the viewer chose list) ---------- */
    var layoutToggle = $('layoutToggle');

    function applyLayout(layout) {
        root.setAttribute('data-layout', layout);
        // The button shows the layout it switches to.
        setIcon(layoutToggle, layout === 'list' ? 'grid' : 'list');
    }
    applyLayout(lsGet(LAYOUT_KEY) === 'list' ? 'list' : 'grid');

    if (layoutToggle) layoutToggle.addEventListener('click', function () {
        var next = root.getAttribute('data-layout') === 'list' ? 'grid' : 'list';
        applyLayout(next);
        lsSet(LAYOUT_KEY, next);
    });

    /* ---------- Toast ---------- */
    var toastEl = null;
    var toastTimer = 0;
    function toast(msg) {
        if (!toastEl) {
            toastEl = el('div', 'toast');
            toastEl.setAttribute('role', 'status');
            document.body.appendChild(toastEl);
        }
        toastEl.textContent = msg;
        toastEl.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(function () { toastEl.classList.remove('show'); }, 2000);
    }

    /* ---------- Cover fade-in ---------- */
    document.addEventListener('load', function (e) {
        if (e.target.tagName === 'IMG') e.target.classList.add('loaded');
    }, true);
    document.addEventListener('error', function (e) {
        if (e.target.tagName === 'IMG') e.target.classList.add('loaded', 'broken');
    }, true);
    function markCompleteImages(scope) {
        $$('img', scope).forEach(function (img) { if (img.complete) img.classList.add('loaded'); });
    }

    /* ---------- Player ---------- */
    var player = $('player');
    if (!player) return; // no player bar on this page

    var bar = $('playerBar');
    var playBtn = $('playButton');
    var prevBtn = $('prevButton');
    var nextBtn = $('nextButton');
    var shuffleBtn = $('shuffleButton');
    var repeatBtn = $('repeatButton');
    var muteBtn = $('muteButton');
    var seek = $('seek');
    var volume = $('volume');
    var pbNow = $('pbNow');
    var pbCollapse = $('pbCollapse');
    var pbCover = $('pbCover');
    var pbTitle = $('pbTitle');
    var pbArtist = $('pbArtist');
    var pbCurrent = $('pbCurrent');
    var pbDuration = $('pbDuration');

    var queueButton = $('queueButton');
    var queuePanel = $('queuePanel');
    var queueBackdrop = $('queueBackdrop');
    var queueList = $('queueList');
    var queueClose = $('queueClose');
    var queueClear = $('queueClear');

    var queueDialog = $('queueDialog');
    var queueDialogBackdrop = $('queueDialogBackdrop');

    // The queue holds self-contained track descriptors ({src,title,artist,
    // album,duration,cover,accent}) rather than DOM indices, so it survives
    // navigation between folder pages. `queuePos` is the position within
    // `queue` of the track that's playing (-1 = none). `src` is an absolute URL
    // for reliable matching across pages.
    var queue = [];
    var queuePos = -1;
    var seeking = false;

    var modes = lsJSON(MODES_KEY) || {};
    var shuffle = !!modes.shuffle;
    var repeatMode = ['off', 'all', 'one'].indexOf(modes.repeat) !== -1 ? modes.repeat : 'off';

    function currentDescriptor() {
        return (queuePos >= 0 && queuePos < queue.length) ? queue[queuePos] : null;
    }

    function absUrl(src) {
        var a = document.createElement('a');
        a.href = src || '';
        return a.href;
    }

    // Track rows of the page currently shown (changes on in-place navigation).
    function pageTracks() { return $$('#main .track'); }

    function descriptorFromEl(row) {
        return {
            src: absUrl(row.getAttribute('data-src')),
            title: row.getAttribute('data-title') || '',
            artist: row.getAttribute('data-artist') || '',
            album: row.getAttribute('data-album') || '',
            duration: '',
            cover: row.getAttribute('data-cover') || '',
            accent: row.getAttribute('data-accent') || ''
        };
    }

    function folderDescriptors() { return pageTracks().map(descriptorFromEl); }

    function queueIndexOfSrc(src) {
        for (var i = 0; i < queue.length; i++) {
            if (queue[i].src === src) return i;
        }
        return -1;
    }

    function elForSrc(src) {
        var rows = pageTracks();
        for (var i = 0; i < rows.length; i++) {
            if (absUrl(rows[i].getAttribute('data-src')) === src) return rows[i];
        }
        return null;
    }

    function fmt(s) {
        if (!isFinite(s) || s < 0) s = 0;
        s = Math.floor(s);
        var m = Math.floor(s / 60);
        var sec = s % 60;
        return m + ':' + (sec < 10 ? '0' : '') + sec;
    }

    function fmtLong(s) {
        var h = Math.floor(s / 3600);
        var m = Math.max(1, Math.floor((s % 3600) / 60));
        return h ? h + ' h ' + m + ' min' : m + ' min';
    }

    function setActive(src) {
        pageTracks().forEach(function (t) { t.classList.remove('playing'); });
        var row = src && elForSrc(src);
        if (row) row.classList.add('playing');
    }

    // Retint an element with an album's colour ("<hue> <sat>"), or reset it.
    function applyAccent(node, accent) {
        var parts = (accent || '').split(' ');
        if (parts.length === 2) {
            node.setAttribute('data-accent', accent);
            node.style.setProperty('--hue', parts[0]);
            node.style.setProperty('--sat', parts[1] + '%');
        } else {
            node.removeAttribute('data-accent');
            node.style.removeProperty('--hue');
            node.style.removeProperty('--sat');
        }
    }

    function safePlay() {
        var p = player.play();
        if (p && p.catch) p.catch(function () {});
    }

    function loadDescriptor(d, autoplay) {
        if (!d) return;
        player.src = d.src;
        setActive(d.src);
        applyAccent(bar, d.accent);

        if (d.cover) pbCover.src = d.cover;
        else pbCover.removeAttribute('src');

        pbTitle.textContent = d.title || '';
        pbArtist.textContent = [d.artist, d.album].filter(Boolean).join(' · ');
        updateMediaSession(d);

        if (autoplay) safePlay();
    }

    /* ---------- Media Session (lock screen, headphones, media keys) ---------- */
    var mediaSession = 'mediaSession' in navigator ? navigator.mediaSession : null;

    function updateMediaSession(d) {
        if (!mediaSession || !window.MediaMetadata) return;
        try {
            mediaSession.metadata = new MediaMetadata({
                title: d.title || '',
                artist: d.artist || '',
                album: d.album || '',
                artwork: d.cover ? [{ src: absUrl(d.cover) }] : []
            });
        } catch (e) {}
    }

    function updatePositionState() {
        if (!mediaSession || !mediaSession.setPositionState) return;
        if (!isFinite(player.duration) || player.duration <= 0) return;
        try {
            mediaSession.setPositionState({
                duration: player.duration,
                playbackRate: player.playbackRate || 1,
                position: Math.min(player.currentTime, player.duration)
            });
        } catch (e) {}
    }

    if (mediaSession) {
        // No seekbackward/seekforward handlers on purpose: when present, iOS
        // replaces the lock screen's previous/next buttons with ±10s skips.
        var handlers = {
            play: function () { togglePlay(true); },
            pause: function () { player.pause(); },
            previoustrack: prevTrack,
            nexttrack: nextTrack,
            seekto: function (details) {
                if (details.fastSeek && 'fastSeek' in player) player.fastSeek(details.seekTime);
                else player.currentTime = details.seekTime;
                updatePositionState();
            },
            stop: function () { player.pause(); player.currentTime = 0; }
        };
        Object.keys(handlers).forEach(function (action) {
            try { mediaSession.setActionHandler(action, handlers[action]); } catch (e) {}
        });
    }

    /* ---------- Queue navigation ---------- */
    function nextPos() {
        if (shuffle && queue.length > 1) {
            var n;
            do { n = Math.floor(Math.random() * queue.length); } while (n === queuePos);
            return n;
        }
        return (queuePos + 1) % queue.length;
    }

    function prevPos() {
        if (shuffle && queue.length > 1) {
            var n;
            do { n = Math.floor(Math.random() * queue.length); } while (n === queuePos);
            return n;
        }
        return (queuePos - 1 + queue.length) % queue.length;
    }

    function playQueuePos(pos) {
        if (pos < 0 || pos >= queue.length) return;
        queuePos = pos;
        loadDescriptor(queue[pos], true);
        renderQueue();
        saveQueue();
    }

    function togglePlay(forcePlay) {
        if (queuePos === -1) { if (queue.length) playQueuePos(0); return; }
        if (player.paused || forcePlay) safePlay(); else player.pause();
    }

    function nextTrack() { if (queue.length) playQueuePos(nextPos()); }

    function prevTrack() {
        if (player.currentTime > 3) { player.currentTime = 0; return; }
        if (queue.length) playQueuePos(prevPos());
    }

    function seekBy(seconds) {
        if (!player.duration) return;
        player.currentTime = Math.max(0, Math.min(player.duration - 0.25, player.currentTime + seconds));
        updatePositionState();
    }

    /* ---------- Queue mutation ---------- */
    // Drop a track from the queue (but never the one playing), keeping queuePos valid.
    function removeFromQueue(src) {
        var idx = queueIndexOfSrc(src);
        if (idx === -1 || idx === queuePos) return;
        queue.splice(idx, 1);
        if (idx < queuePos) queuePos--;
    }

    function playNextDesc(d) {
        removeFromQueue(d.src);
        var at = queuePos >= 0 ? queuePos + 1 : 0;
        queue.splice(at, 0, d);
        renderQueue();
        saveQueue();
    }

    function addToQueueDesc(d) {
        removeFromQueue(d.src);
        queue.push(d);
        renderQueue();
        saveQueue();
    }

    // Play a track right away without dropping the rest of the queue.
    function playNow(d) {
        var pos = queueIndexOfSrc(d.src);
        if (pos === -1) {
            playNextDesc(d);
            pos = queueIndexOfSrc(d.src);
        }
        playQueuePos(pos);
    }

    // Append every track on the current page that isn't already queued.
    function appendFolder() {
        folderDescriptors().forEach(function (fd) {
            if (queueIndexOfSrc(fd.src) === -1) queue.push(fd);
        });
    }

    function addFolderToQueue() {
        appendFolder();
        renderQueue();
        saveQueue();
        openQueue();
    }

    // Replace the queue with this page's tracks (optionally shuffled) and play.
    function playFolder(shuffled) {
        var list = folderDescriptors();
        if (!list.length) return;
        if (shuffled) {
            for (var i = list.length - 1; i > 0; i--) {
                var j = Math.floor(Math.random() * (i + 1));
                var tmp = list[i]; list[i] = list[j]; list[j] = tmp;
            }
        }
        queue = list;
        playQueuePos(0);
    }

    function removeAt(pos) {
        if (pos < 0 || pos >= queue.length || pos === queuePos) return;
        queue.splice(pos, 1);
        if (pos < queuePos) queuePos--;
        renderQueue();
        saveQueue();
    }

    function moveItem(from, to) {
        if (from === to || from < 0 || to < 0 || from >= queue.length || to >= queue.length) return;
        var cur = currentDescriptor();
        var item = queue.splice(from, 1)[0];
        queue.splice(to, 0, item);
        if (cur) queuePos = queue.indexOf(cur);
        renderQueue();
        saveQueue();
    }

    function clearQueue() {
        if (queuePos >= 0) { queue = [queue[queuePos]]; queuePos = 0; }
        else { queue = []; }
        renderQueue();
        saveQueue();
    }

    /* ---------- Queue drawer rendering ---------- */
    function coverNode(className, cover) {
        var wrap = el('span', className);
        if (cover) {
            var img = document.createElement('img');
            img.src = cover;
            img.alt = '';
            wrap.appendChild(img);
        } else {
            wrap.appendChild(svgIcon('music'));
        }
        return wrap;
    }

    function renderQueue() {
        if (!queueList) return;
        queueList.textContent = '';
        if (!queue.length) {
            queueList.appendChild(el('li', 'queue-empty', 'Queue is empty'));
            return;
        }
        queue.forEach(function (d, pos) {
            var li = el('li', 'queue-item' + (pos === queuePos ? ' current' : ''));
            li.setAttribute('draggable', 'true');
            li.dataset.pos = pos;

            var meta = el('span', 'queue-item-meta');
            meta.appendChild(el('span', 'queue-item-title', d.title || ''));
            meta.appendChild(el('span', 'queue-item-sub', [d.artist, d.album].filter(Boolean).join(' · ')));

            li.appendChild(coverNode('queue-cover', d.cover));
            li.appendChild(meta);
            if (pos !== queuePos) {
                var rm = el('button', 'queue-remove');
                rm.title = 'Remove';
                rm.setAttribute('aria-label', 'Remove');
                rm.appendChild(svgIcon('x'));
                li.appendChild(rm);
            }
            queueList.appendChild(li);
        });
    }

    /* ---------- "Keep current queue?" dialog ---------- */
    var pendingChoice = null;

    function hideDialog() {
        if (queueDialog) queueDialog.hidden = true;
        if (queueDialogBackdrop) queueDialogBackdrop.hidden = true;
    }

    function resolveChoice(choice) {
        var cb = pendingChoice;
        pendingChoice = null;
        hideDialog();
        if (cb) cb(choice);
    }

    // Ask what to do with the existing queue, then run cb('replace'|'song'|'folder'|'cancel').
    function askQueueChoice(cb) {
        if (!queueDialog) { cb('replace'); return; } // graceful fallback if markup is missing
        pendingChoice = cb;
        queueDialog.hidden = false;
        if (queueDialogBackdrop) queueDialogBackdrop.hidden = false;
    }

    // Click on a track row: decide how it joins the queue, then play it.
    function playFromRow(row) {
        var d = descriptorFromEl(row);
        var pos = queueIndexOfSrc(d.src);
        if (pos !== -1) { playQueuePos(pos); return; } // already queued — just play it

        if (!queue.length) { // nothing to preserve — queue the whole folder
            queue = folderDescriptors();
            playQueuePos(queueIndexOfSrc(d.src));
            return;
        }

        askQueueChoice(function (choice) {
            if (choice === 'cancel') return;
            if (choice === 'replace') {
                queue = folderDescriptors();
                playQueuePos(queueIndexOfSrc(d.src));
            } else if (choice === 'song') {
                queue.push(d);
                playQueuePos(queue.length - 1);
            } else if (choice === 'folder') {
                appendFolder();
                playQueuePos(queueIndexOfSrc(d.src));
            }
        });
    }

    // Clicking the playing track toggles pause; any other track starts playing.
    function activateTrack(row) {
        var cur = currentDescriptor();
        var src = absUrl(row.getAttribute('data-src'));
        if (cur && cur.src === src && player.src) { togglePlay(); return; }
        playFromRow(row);
    }

    /* ---------- Sharing + playlist export ---------- */
    function fileName(src) {
        var last = (src || '').split('/').pop();
        try { return decodeURIComponent(last); } catch (e) { return last; }
    }

    function shareTrack(row) {
        var url = location.origin + location.pathname + '#play=' +
            encodeURIComponent(fileName(row.getAttribute('data-src')));
        if (navigator.clipboard && window.isSecureContext) {
            navigator.clipboard.writeText(url).then(function () { toast('Link copied'); },
                function () { window.prompt('Copy this link', url); });
        } else {
            window.prompt('Copy this link', url);
        }
    }

    function downloadM3U() {
        var list = folderDescriptors();
        if (!list.length) return;
        var lines = ['#EXTM3U'];
        list.forEach(function (d) {
            lines.push('#EXTINF:' + (durations[d.src] || -1) + ',' +
                [d.artist, d.title].filter(Boolean).join(' - '));
            lines.push(d.src);
        });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([lines.join('\n') + '\n'], { type: 'audio/x-mpegurl' }));
        var main = $('main');
        var name = (main && main.getAttribute('data-title')) || 'playlist';
        a.download = name.replace(/[\\/:*?"<>|]+/g, '_') + '.m3u8';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    }

    // Open a shared "#play=<file>" link: highlight the track and queue it up.
    function handleHash() {
        var m = /^#play=(.+)$/.exec(location.hash);
        if (!m) return;
        var name;
        try { name = decodeURIComponent(m[1]); } catch (e) { return; }
        history.replaceState(history.state, '', location.pathname + location.search);
        var row = pageTracks().filter(function (t) {
            return fileName(t.getAttribute('data-src')) === name;
        })[0];
        if (!row) return;
        row.scrollIntoView({ block: 'center' });
        row.classList.add('flash');
        setTimeout(function () { row.classList.remove('flash'); }, 1600);
        var cur = currentDescriptor();
        if (!cur || cur.src !== absUrl(row.getAttribute('data-src'))) playFromRow(row);
    }

    /* ---------- Page interactions (delegated, so they survive navigation) ---------- */
    document.addEventListener('click', function (e) {
        var action = e.target.closest('[data-action]');
        if (action) {
            var name = action.getAttribute('data-action');
            if (name === 'play-all') playFolder(false);
            else if (name === 'shuffle-all') playFolder(true);
            else if (name === 'queue-all') addFolderToQueue();
            else if (name === 'm3u') downloadM3U();
            return;
        }

        var row = e.target.closest('#main .track');
        if (!row) return;
        if (e.target.closest('.track-download')) return; // let downloads through
        if (e.target.closest('.play-next')) { playNextDesc(descriptorFromEl(row)); toast('Playing next'); return; }
        if (e.target.closest('.add-queue')) { addToQueueDesc(descriptorFromEl(row)); toast('Added to queue'); return; }
        if (e.target.closest('.share-track')) { shareTrack(row); return; }
        activateTrack(row);
    });

    /* ---------- Transport controls ---------- */
    function paintModes() {
        if (shuffleBtn) {
            shuffleBtn.classList.toggle('active', shuffle);
            shuffleBtn.setAttribute('aria-pressed', String(shuffle));
        }
        if (repeatBtn) {
            repeatBtn.classList.toggle('active', repeatMode !== 'off');
            setIcon(repeatBtn, repeatMode === 'one' ? 'repeat-1' : 'repeat');
            repeatBtn.title = 'Repeat: ' + repeatMode;
        }
    }

    function saveModes() { lsSet(MODES_KEY, JSON.stringify({ shuffle: shuffle, repeat: repeatMode })); }

    if (playBtn) playBtn.addEventListener('click', function () { togglePlay(); });
    if (nextBtn) nextBtn.addEventListener('click', nextTrack);
    if (prevBtn) prevBtn.addEventListener('click', prevTrack);

    if (shuffleBtn) shuffleBtn.addEventListener('click', function () {
        shuffle = !shuffle;
        paintModes();
        saveModes();
    });

    if (repeatBtn) repeatBtn.addEventListener('click', function () {
        repeatMode = repeatMode === 'off' ? 'all' : (repeatMode === 'all' ? 'one' : 'off');
        paintModes();
        saveModes();
    });
    paintModes();

    function paintVolume() {
        setIcon(muteBtn, player.muted || player.volume === 0 ? 'volume-x' : 'volume');
    }
    function toggleMute() { player.muted = !player.muted; }
    if (muteBtn) muteBtn.addEventListener('click', toggleMute);
    player.addEventListener('volumechange', paintVolume);

    /* ---------- Full-screen player (phones) ---------- */
    var narrow = window.matchMedia ? matchMedia('(max-width: 720px)') : null;

    function expandPlayer() {
        if (!narrow || !narrow.matches || queuePos === -1) return;
        bar.classList.add('expanded');
        document.body.classList.add('player-open');
    }
    function collapsePlayer() {
        bar.classList.remove('expanded');
        document.body.classList.remove('player-open');
    }
    if (pbNow) pbNow.addEventListener('click', expandPlayer);
    if (pbCollapse) pbCollapse.addEventListener('click', collapsePlayer);
    if (narrow && narrow.addEventListener) {
        narrow.addEventListener('change', function () { if (!narrow.matches) collapsePlayer(); });
    }

    /* ---------- Queue drawer controls ---------- */
    function openQueue() {
        if (queuePanel) queuePanel.hidden = false;
        if (queueBackdrop) queueBackdrop.hidden = false;
        if (queueButton) queueButton.classList.add('active');
    }
    function closeQueue() {
        if (queuePanel) queuePanel.hidden = true;
        if (queueBackdrop) queueBackdrop.hidden = true;
        if (queueButton) queueButton.classList.remove('active');
    }
    if (queueButton) queueButton.addEventListener('click', function () {
        if (queuePanel && queuePanel.hidden) openQueue(); else closeQueue();
    });
    if (queueClose) queueClose.addEventListener('click', closeQueue);
    if (queueBackdrop) queueBackdrop.addEventListener('click', closeQueue);
    if (queueClear) queueClear.addEventListener('click', clearQueue);

    /* ---------- Dialog controls ---------- */
    var qdReplace = $('qdReplace');
    var qdAddSong = $('qdAddSong');
    var qdAddFolder = $('qdAddFolder');
    var qdCancel = $('qdCancel');
    if (qdReplace) qdReplace.addEventListener('click', function () { resolveChoice('replace'); });
    if (qdAddSong) qdAddSong.addEventListener('click', function () { resolveChoice('song'); });
    if (qdAddFolder) qdAddFolder.addEventListener('click', function () { resolveChoice('folder'); });
    if (qdCancel) qdCancel.addEventListener('click', function () { resolveChoice('cancel'); });
    if (queueDialogBackdrop) queueDialogBackdrop.addEventListener('click', function () { resolveChoice('cancel'); });

    if (queueList) {
        queueList.addEventListener('click', function (e) {
            var li = e.target.closest('.queue-item');
            if (!li) return;
            var pos = parseInt(li.dataset.pos, 10);
            if (e.target.closest('.queue-remove')) { removeAt(pos); return; }
            playQueuePos(pos);
        });

        var dragFrom = null;
        function clearDragOver() {
            $$('.drag-over', queueList).forEach(function (n) { n.classList.remove('drag-over'); });
        }
        queueList.addEventListener('dragstart', function (e) {
            var li = e.target.closest('.queue-item');
            if (!li) return;
            dragFrom = parseInt(li.dataset.pos, 10);
            li.classList.add('dragging');
            if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
        });
        queueList.addEventListener('dragend', function (e) {
            var li = e.target.closest('.queue-item');
            if (li) li.classList.remove('dragging');
            clearDragOver();
            dragFrom = null;
        });
        queueList.addEventListener('dragover', function (e) {
            if (dragFrom === null) return;
            e.preventDefault();
            var li = e.target.closest('.queue-item');
            if (!li) return;
            clearDragOver();
            li.classList.add('drag-over');
        });
        queueList.addEventListener('drop', function (e) {
            if (dragFrom === null) return;
            e.preventDefault();
            var li = e.target.closest('.queue-item');
            clearDragOver();
            if (!li) return;
            moveItem(dragFrom, parseInt(li.dataset.pos, 10));
            dragFrom = null;
        });
    }

    /* ---------- Audio element events ---------- */
    function paintPlaying() {
        setIcon(playBtn, player.paused ? 'play' : 'pause');
        root.classList.toggle('is-paused', player.paused);
        if (mediaSession) mediaSession.playbackState = player.paused ? 'paused' : 'playing';
    }
    player.addEventListener('play', paintPlaying);
    player.addEventListener('pause', function () {
        paintPlaying();
        saveResume(true);
    });

    // Capture the exact position/playing state before the page goes away, so a
    // reload or a later visit can resume from the right spot (timeupdate only
    // fires ~4x/sec and is throttled).
    window.addEventListener('pagehide', function () {
        saveResume(true);
        rememberScroll();
    });
    document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'hidden') saveResume(true);
    });

    player.addEventListener('loadedmetadata', function () {
        if (pbDuration) pbDuration.textContent = fmt(player.duration);
        rememberDuration(player.src, player.duration);
        updatePositionState();
    });

    // Paint the accent-filled portion of a range input up to its thumb. CSS reads
    // the --fill custom property for the track gradient (no pure-CSS equivalent).
    function setFill(input) {
        if (!input) return;
        var min = parseFloat(input.min) || 0;
        var max = parseFloat(input.max) || 100;
        var pct = max > min ? ((parseFloat(input.value) - min) / (max - min)) * 100 : 0;
        input.style.setProperty('--fill', pct + '%');
    }

    var lastPositionUpdate = 0;
    player.addEventListener('timeupdate', function () {
        if (!seeking && seek) {
            seek.value = player.duration ? (player.currentTime / player.duration) * 100 : 0;
            setFill(seek);
        }
        if (pbCurrent) pbCurrent.textContent = fmt(player.currentTime);
        var now = Date.now();
        if (now - lastPositionUpdate > 5000) {
            lastPositionUpdate = now;
            updatePositionState();
        }
        saveResume();
    });

    player.addEventListener('ended', function () {
        if (repeatMode === 'one') { playQueuePos(queuePos); return; }
        if (repeatMode === 'off' && !shuffle && queuePos === queue.length - 1) {
            paintPlaying(); // stop at the end of the queue
            return;
        }
        nextTrack();
    });

    if (seek) {
        setFill(seek);
        seek.addEventListener('input', function () { seeking = true; setFill(seek); });
        seek.addEventListener('change', function () {
            if (player.duration) player.currentTime = (seek.value / 100) * player.duration;
            seeking = false;
            updatePositionState();
        });
    }

    if (volume) {
        var savedVolume = lsGet(VOLUME_KEY);
        if (savedVolume !== null && savedVolume !== '') {
            volume.value = savedVolume;
            player.volume = parseFloat(savedVolume);
        }
        setFill(volume);
        volume.addEventListener('input', function () {
            player.volume = parseFloat(volume.value);
            player.muted = false;
            setFill(volume);
            lsSet(VOLUME_KEY, volume.value);
        });
    }
    paintVolume();

    /* ---------- Track durations ---------- */
    // Tags aren't read at generation time, so lengths are learned in the
    // browser — from playback and a gentle background probe of the current
    // page — and cached per track URL.
    var durations = lsJSON(DURATIONS_KEY) || {};
    var durationsTimer = 0;

    function saveDurations() {
        var keys = Object.keys(durations);
        var excess = keys.length - 20000;
        for (var i = 0; i < excess; i++) delete durations[keys[i]];
        lsSet(DURATIONS_KEY, JSON.stringify(durations));
    }

    function rememberDuration(src, secs) {
        if (!src || !isFinite(secs) || secs <= 0) return;
        secs = Math.round(secs);
        if (durations[src] === secs) return;
        durations[src] = secs;
        clearTimeout(durationsTimer);
        durationsTimer = setTimeout(saveDurations, 1000);
        paintDurations();
    }

    function paintDurations() {
        var rows = pageTracks();
        var known = 0;
        var total = 0;
        rows.forEach(function (row) {
            var secs = durations[absUrl(row.getAttribute('data-src'))];
            if (!secs) return;
            known++;
            total += secs;
            var cell = row.querySelector('.track-duration');
            if (cell) cell.textContent = fmt(secs);
        });
        var heroDuration = $('heroDuration');
        if (heroDuration) {
            heroDuration.hidden = !(rows.length && known === rows.length);
            heroDuration.textContent = fmtLong(total);
        }
    }

    var probe = null;
    var probeToken = 0;

    function startProbe() {
        var token = ++probeToken;
        var conn = navigator.connection;
        if (conn && conn.saveData) return;
        var pending = pageTracks().map(function (row) { return absUrl(row.getAttribute('data-src')); })
            .filter(function (src) { return !durations[src]; })
            .slice(0, 60);
        if (!pending.length) return;
        if (!probe) {
            probe = new Audio();
            probe.preload = 'metadata';
            probe.muted = true;
        }

        function step() {
            if (token !== probeToken) return;
            var src = pending.shift();
            if (!src) {
                probe.removeAttribute('src');
                probe.load();
                return;
            }
            if (durations[src]) { step(); return; }
            var timer = 0;
            function done() {
                probe.removeEventListener('loadedmetadata', onMeta);
                probe.removeEventListener('error', done);
                clearTimeout(timer);
                if (token === probeToken) setTimeout(step, 100);
            }
            function onMeta() {
                if (probe.src === src) rememberDuration(src, probe.duration);
                done();
            }
            probe.addEventListener('loadedmetadata', onMeta);
            probe.addEventListener('error', done);
            timer = setTimeout(done, 8000);
            probe.src = src;
        }
        setTimeout(step, 1500);
    }

    /* ---------- Library search ---------- */
    var search = $('search');
    var results = $('searchResults');
    var library = null;
    var libraryLoading = null;

    function norm(s) {
        return (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    }

    // Mirrors Python's urllib.parse.quote (safe='/'), so URLs built here match
    // the data-src the generator wrote and the "now playing" highlight lines up.
    function encodeSeg(s) {
        return encodeURIComponent(s).replace(/[!'()*]/g, function (c) {
            return '%' + c.charCodeAt(0).toString(16).toUpperCase();
        });
    }

    // Mirrors clean_title_from_filename() in generate.py.
    function titleFromFile(name) {
        var dot = name.lastIndexOf('.');
        var stem = dot > 0 ? name.slice(0, dot) : name;
        return stem.replace(/[_-]/g, ' ').split(/\s+/).filter(Boolean).join(' ') || name;
    }

    function loadLibrary() {
        if (!libraryLoading) {
            libraryLoading = fetch('search.json', { cache: 'no-cache' })
                .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
                .then(function (data) {
                    var folders = data.folders.map(function (f) {
                        return { name: f[0], page: f[1], parent: f[2], cover: f[3], accent: f[4] };
                    });
                    folders.forEach(function (f) {
                        var parent = f.parent >= 0 ? folders[f.parent] : null;
                        f.segs = parent ? parent.segs.concat([f.name]) : [];
                        f.path = f.segs.join(' / ');
                        f.urlBase = data.base + f.segs.map(encodeSeg).join('/') + (f.segs.length ? '/' : '');
                        f.artist = f.segs.length >= 2 ? f.segs[f.segs.length - 2] : '';
                        f.hay = norm(f.path);
                    });
                    var tracks = data.tracks.map(function (t) {
                        var f = folders[t[0]];
                        var title = titleFromFile(t[1]);
                        return { folder: f, file: t[1], title: title, hay: norm(title + ' ' + f.path) };
                    });
                    library = { folders: folders.slice(1), tracks: tracks }; // [0] is the root
                    return library;
                });
            libraryLoading.catch(function () { libraryLoading = null; });
        }
        return libraryLoading;
    }

    function descriptorFromHit(t) {
        var f = t.folder;
        return {
            src: absUrl(f.urlBase + encodeSeg(t.file)),
            title: t.title,
            artist: f.artist,
            album: f.name,
            duration: '',
            cover: f.cover,
            accent: f.accent
        };
    }

    function openResults() { if (results) results.hidden = false; }
    function closeResults() { if (results) results.hidden = true; }
    function clearSearch() {
        if (search) search.value = '';
        closeResults();
    }

    function resultSection(title) {
        var section = el('div', 'sr-section');
        section.appendChild(el('div', 'sr-heading', title));
        results.appendChild(section);
        return section;
    }

    function resultItem(tag, cover, title, sub) {
        var item = el(tag, 'sr-item');
        item.appendChild(coverNode('sr-cover', cover));
        var meta = el('span', 'sr-meta');
        meta.appendChild(el('span', 'sr-title', title));
        meta.appendChild(el('span', 'sr-sub', sub));
        item.appendChild(meta);
        return item;
    }

    function runSearch() {
        if (!search || !results) return;
        var q = norm(search.value.trim());
        if (q.length < 2) { closeResults(); return; }
        openResults();

        if (!library) {
            results.textContent = '';
            results.appendChild(el('div', 'sr-empty', 'Loading library…'));
            loadLibrary().then(runSearch, function () {
                results.textContent = '';
                results.appendChild(el('div', 'sr-empty', 'Search is unavailable — regenerate the site.'));
            });
            return;
        }

        var terms = q.split(/\s+/);
        function matches(hay) {
            for (var i = 0; i < terms.length; i++) {
                if (hay.indexOf(terms[i]) === -1) return false;
            }
            return true;
        }

        var folderHits = [];
        for (var i = 0; i < library.folders.length && folderHits.length < 8; i++) {
            if (matches(library.folders[i].hay)) folderHits.push(library.folders[i]);
        }
        var trackHits = [];
        var trackTotal = 0;
        for (var j = 0; j < library.tracks.length; j++) {
            if (!matches(library.tracks[j].hay)) continue;
            trackTotal++;
            if (trackHits.length < 50) trackHits.push(library.tracks[j]);
        }

        results.textContent = '';
        if (!folderHits.length && !trackHits.length) {
            results.appendChild(el('div', 'sr-empty', 'No matches'));
            return;
        }
        if (folderHits.length) {
            var fs = resultSection('Folders');
            folderHits.forEach(function (f) {
                var a = resultItem('a', f.cover, f.name, f.segs.slice(0, -1).join(' / '));
                a.href = f.page === 'index.html' ? './' : encodeSeg(f.page);
                fs.appendChild(a);
            });
        }
        if (trackHits.length) {
            var ts = resultSection(trackTotal > trackHits.length
                ? 'Tracks (' + trackHits.length + ' of ' + trackTotal + ')' : 'Tracks');
            trackHits.forEach(function (t) {
                var row = resultItem('div', t.folder.cover, t.title, t.folder.path);
                row.classList.add('sr-track');
                row.tabIndex = 0;
                row.setAttribute('role', 'button');
                row._hit = t;
                var add = el('button', 'sr-add');
                add.type = 'button';
                add.title = 'Add to queue';
                add.setAttribute('aria-label', 'Add to queue');
                add.appendChild(svgIcon('add-queue'));
                row.appendChild(add);
                var open = el('a', 'sr-open');
                open.href = encodeSeg(t.folder.page);
                open.title = 'Open folder';
                open.setAttribute('aria-label', 'Open folder');
                open.appendChild(svgIcon('folder'));
                row.appendChild(open);
                ts.appendChild(row);
            });
        }
    }

    function moveResultFocus(dir) {
        var items = $$('.sr-item', results);
        if (!items.length) return;
        var at = items.indexOf(document.activeElement);
        if (at === -1 && dir < 0) { search.focus(); return; }
        var next = at + dir;
        if (next < 0) { search.focus(); return; }
        if (next < items.length) items[next].focus();
    }

    if (search && results) {
        search.addEventListener('input', runSearch);
        search.addEventListener('focus', function () {
            loadLibrary().catch(function () {});
            if (search.value.trim().length >= 2) runSearch();
        });
        search.addEventListener('keydown', function (e) {
            if (e.key === 'ArrowDown') { e.preventDefault(); moveResultFocus(1); }
        });
        results.addEventListener('keydown', function (e) {
            if (e.key === 'ArrowDown') { e.preventDefault(); moveResultFocus(1); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); moveResultFocus(-1); }
            else if (e.key === 'Enter' && e.target.classList.contains('sr-track')) {
                e.preventDefault();
                playNow(descriptorFromHit(e.target._hit));
            }
        });
        results.addEventListener('click', function (e) {
            if (e.target.closest('a')) { clearSearch(); return; } // navigation handles it
            var row = e.target.closest('.sr-track');
            if (!row) return;
            var d = descriptorFromHit(row._hit);
            if (e.target.closest('.sr-add')) { addToQueueDesc(d); toast('Added to queue'); return; }
            playNow(d);
        });
        document.addEventListener('click', function (e) {
            if (!results.hidden && !e.target.closest('.topbar')) closeResults();
        });
    }

    /* ---------- Keyboard shortcuts ---------- */
    document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') {
            if (queueDialog && !queueDialog.hidden) resolveChoice('cancel');
            else if (results && !results.hidden) { clearSearch(); if (search) search.blur(); }
            else if (bar.classList.contains('expanded')) collapsePlayer();
            else if (queuePanel && !queuePanel.hidden) closeQueue();
            return;
        }
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        var t = e.target;
        var tag = t && t.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (t && t.isContentEditable)) return;
        if (queueDialog && !queueDialog.hidden) return;

        var onTrack = t && t.classList && t.classList.contains('track');
        var onControl = t && t.closest && t.closest('button, a, [role="button"]');

        switch (e.key) {
        case ' ':
            if (onTrack) { e.preventDefault(); activateTrack(t); return; }
            if (onControl) return; // let Space press the focused button
            e.preventDefault();
            togglePlay();
            break;
        case 'k':
        case 'K':
            togglePlay();
            break;
        case 'Enter':
            if (onTrack) { e.preventDefault(); activateTrack(t); }
            break;
        case 'ArrowLeft':
        case 'ArrowRight':
            e.preventDefault();
            var dir = e.key === 'ArrowRight' ? 1 : -1;
            if (e.shiftKey) { if (dir > 0) nextTrack(); else prevTrack(); }
            else seekBy(5 * dir);
            break;
        case 'm':
        case 'M':
            toggleMute();
            break;
        case '/':
            if (search) { e.preventDefault(); search.focus(); search.select(); }
            break;
        }
    });

    /* ---------- In-place navigation ---------- */
    // Folder links load the next page with fetch() and swap #crumbs/#main/
    // #footer, so the <audio> element (and playback) is never torn down.
    // Any failure falls back to a normal page load.
    var navToken = 0;
    var currentPath = location.pathname + location.search;

    function rememberScroll() {
        try {
            var state = history.state || {};
            state.scrollY = window.scrollY;
            history.replaceState(state, '');
        } catch (e) {}
    }

    function swapPage(doc) {
        var newMain = doc.getElementById('main');
        var main = $('main');
        if (!newMain || !main) return false;
        document.title = doc.title;
        ['crumbs', 'footer'].forEach(function (id) {
            var mine = $(id);
            var theirs = doc.getElementById(id);
            if (mine && theirs) mine.innerHTML = theirs.innerHTML;
        });
        main.replaceWith(document.adoptNode(newMain));
        return true;
    }

    function navigate(url, push, scrollY) {
        var token = ++navToken;
        clearSearch();
        collapsePlayer();
        root.classList.add('is-loading');
        fetch(url, { credentials: 'same-origin' })
            .then(function (r) { if (!r.ok) throw new Error(r.status); return r.text(); })
            .then(function (text) {
                if (token !== navToken) return;
                var doc = new DOMParser().parseFromString(text, 'text/html');
                if (!doc.getElementById('main')) throw new Error('not a gallery page');
                if (push) {
                    rememberScroll();
                    history.pushState({}, '', url);
                }
                swapPage(doc);
                currentPath = location.pathname + location.search;
                window.scrollTo(0, scrollY || 0);
                initPage();
                var main = $('main');
                if (main) main.focus({ preventScroll: true });
            })
            .catch(function () { if (token === navToken) location.href = url; })
            .then(function () { if (token === navToken) root.classList.remove('is-loading'); });
    }

    document.addEventListener('click', function (e) {
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        var a = e.target.closest('a[href]');
        if (!a || a.hasAttribute('download') || (a.target && a.target !== '_self')) return;
        if (a.origin !== location.origin || !/(\.html|\/)$/.test(a.pathname)) return;
        if (a.pathname === location.pathname && a.search === location.search && a.hash) return;
        e.preventDefault();
        navigate(a.href, a.href !== location.href);
    });

    window.addEventListener('popstate', function (e) {
        if (location.pathname + location.search === currentPath) { handleHash(); return; }
        navigate(location.href, false, e.state && e.state.scrollY);
    });

    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

    // Per-page setup, run on first load and after every in-place navigation.
    function initPage() {
        if (layoutToggle) layoutToggle.hidden = !document.querySelector('#main .folder-list'); // only folders have two layouts
        var cur = currentDescriptor();
        setActive(cur ? cur.src : null);
        paintDurations();
        startProbe();
        markCompleteImages($('main'));
        var crumbs = $('crumbs');
        if (crumbs) crumbs.scrollLeft = crumbs.scrollWidth;
        handleHash();
    }

    /* ---------- Persistence ---------- */
    var lastSave = 0;
    function writeResume() {
        if (!player.src) return;
        lsSet(RESUME_KEY, JSON.stringify({
            src: player.src,
            time: player.currentTime,
            playing: !player.paused
        }));
    }
    // Throttled during playback; force=true bypasses the throttle so we capture
    // the exact position on pause and right before the page unloads.
    function saveResume(force) {
        var now = Date.now();
        if (!force && now - lastSave < 3000) return;
        lastSave = now;
        writeResume();
    }

    function saveQueue() {
        lsSet(QUEUE_KEY, JSON.stringify({ queue: queue, pos: queuePos }));
    }

    // The queue is self-contained, so it restores regardless of which folder
    // page we're on. Items from an older index-based format are ignored.
    function restoreQueue() {
        var data = lsJSON(QUEUE_KEY);
        if (!data || !Array.isArray(data.queue)) return;
        var clean = [];
        var seen = {};
        for (var i = 0; i < data.queue.length; i++) {
            var d = data.queue[i];
            if (!d || typeof d !== 'object' || typeof d.src !== 'string' || !d.src || seen[d.src]) continue;
            seen[d.src] = 1;
            clean.push({
                src: d.src,
                title: d.title || '',
                artist: d.artist || '',
                album: d.album || '',
                duration: d.duration || '',
                cover: d.cover || '',
                accent: d.accent || ''
            });
        }
        queue = clean;
        queuePos = (typeof data.pos === 'number' && data.pos >= 0 && data.pos < queue.length) ? data.pos : -1;
    }

    // Resume playback on the first user gesture when the browser's autoplay
    // policy blocked an automatic play() (common right after a page reload).
    function resumeOnGesture() {
        function go(e) {
            document.removeEventListener('pointerdown', go);
            document.removeEventListener('keydown', go);
            document.removeEventListener('touchstart', go);
            // If the first gesture is itself a playback control (play button,
            // a track row, a search hit…), let that control's own handler start
            // playback. The gesture fires before the control's click event, so
            // playing here would make the handler's toggle pause it instead.
            if (e && e.target && e.target.closest &&
                e.target.closest('#playButton, .track, #prevButton, #nextButton, [data-action], .sr-track')) {
                return;
            }
            safePlay();
        }
        document.addEventListener('pointerdown', go);
        document.addEventListener('keydown', go);
        document.addEventListener('touchstart', go);
    }

    /* ---------- Init: restore queue, resume the last track, set up the page ---------- */
    restoreQueue();
    paintPlaying();

    (function restore() {
        var resume = lsJSON(RESUME_KEY);
        var d = currentDescriptor();
        if (d) {
            loadDescriptor(d, false); // load paused; we seek then (auto)play below
            if (resume && resume.src === d.src) {
                player.addEventListener('loadedmetadata', function seekOnce() {
                    player.removeEventListener('loadedmetadata', seekOnce);
                    // Seek first so playback continues from the saved spot with no
                    // audible blip from 0:00.
                    if (resume.time && resume.time < player.duration) {
                        player.currentTime = resume.time;
                    }
                    // Keep playing after a reload. The browser's autoplay policy
                    // often blocks this on a fresh page; when it does, arm a
                    // one-time listener so playback resumes the moment the user
                    // clicks/taps/presses a key anywhere on the page.
                    if (resume.playing) {
                        var p = player.play();
                        if (p && p.catch) p.catch(function () { resumeOnGesture(); });
                    }
                });
            }
        }
        renderQueue();
    })();

    initPage();
    var savedScroll = history.state && history.state.scrollY;
    if (savedScroll) window.scrollTo(0, savedScroll);
})();
