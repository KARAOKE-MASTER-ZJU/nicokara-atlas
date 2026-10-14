// Browser application: state. See src/app/README.md.
const imported = window.NICOKARA_IMPORTED;
const publicPreview = window.NICOKARA_LOCAL_PUBLIC_LIBRARY;

const preserveExistingResources = !window.NICOKARA_EXPERIMENT;

const pendingDurationResources = new WeakSet();

const searchApiBase = window.NICOKARA_SEARCH_API || ((location.protocol === 'file:') ? 'http://127.0.0.1:8787' : '');

let savedLibrary;

try {
    savedLibrary = JSON.parse(localStorage.getItem('nicokara-library') || 'null');
}
catch {
    savedLibrary = null;
}

const tags = publicPreview?.tags || savedLibrary?.tags || [
    ['live', 'LIVE', 'video'], ['on', 'On Vocal', 'video'], ['off', 'Off Vocal', 'video'], ['custom-time-anomaly', '时间异常', 'video']
].map(([id, name, scope]) => ({ id, name, scope })).concat(imported?.performerTags || []);

const tracks = publicPreview?.tracks || savedLibrary?.tracks || imported?.tracks || [
    { id: 'senbon', title: '千本桜', aliases: ['千本樱', 'Senbonzakura'], note: '黒うさP 的经典 Vocaloid 曲目', tagIds: ['ja'] },
    { id: 'gurenge', title: '紅蓮華', aliases: ['红莲华', 'Gurenge'], note: '动画《鬼灭之刃》主题曲', tagIds: ['ja'] },
    { id: 'dramaturgy', title: 'ドラマツルギー', aliases: ['Dramaturgy'], note: 'Eve 原创曲', tagIds: ['ja'] },
    { id: 'moon', title: '但愿人长久', aliases: ['但願人長久'], note: '经典中文歌曲', tagIds: ['zh'] }
];

const versions = publicPreview?.versions || savedLibrary?.versions || imported?.versions || [
    ['senbon-miku', 'senbon', '初音未来', ['miku', 'orig'], '原版 Vocaloid 演唱'], ['senbon-popipa', 'senbon', "Poppin'Party", ['popipa', 'cover'], 'BanG Dream! 翻唱版本'], ['senbon-roselia', 'senbon', 'Roselia', ['roselia', 'cover'], 'Roselia 翻唱版本'], ['gurenge-lisa', 'gurenge', 'LiSA', ['lisa', 'orig'], '原唱版本'], ['dramaturgy-eve', 'dramaturgy', 'Eve', ['eve', 'orig'], '原唱版本'], ['moon-cover', 'moon', 'Nicokara 合唱团', ['cover'], '示例翻唱版本']
].map(([id, trackId, displayName, tagIds, note]) => ({ id, trackId, displayName, tagIds, note }));

const videos = publicPreview?.videos || savedLibrary?.videos || imported?.videos || [
    ['v1', 'senbon-miku', '官方 MV 字幕版', ['mv', 'on', 'full']], ['v2', 'senbon-miku', '练习伴奏', ['still', 'off', 'full']], ['v3', 'senbon-popipa', '游戏 MV 伴奏版', ['mv', 'off', 'full']], ['v4', 'senbon-popipa', 'Live 精华', ['live', 'on', 'short']], ['v5', 'senbon-roselia', 'Live 字幕版', ['live', 'on', 'full']], ['v6', 'gurenge-lisa', '官方 MV', ['mv', 'on', 'full']], ['v7', 'gurenge-lisa', '卡拉 OK 伴奏', ['still', 'off', 'full']], ['v8', 'dramaturgy-eve', '官方 MV', ['mv', 'on', 'full']], ['v9', 'moon-cover', '卡拉 OK', ['still', 'off', 'full']]
].map(([id, songVersionId, title, tagIds]) => ({ id, songVersionId, title, tagIds, url: 'https://www.youtube.com/results?search_query=' + encodeURIComponent(title), platform: 'YouTube' }));

// The loopback server injects the Revue catalog and saved resources into the main library view.
// Keep it in memory so local browsing never modifies a saved or remote library.
if (Array.isArray(window.NICOKARA_LOCAL_REVUE)) {
    const projectId = 'metadata-project:revue-starlight';
    if (!tags.some(item => item.id === projectId))
        tags.push({id: projectId, name: '少女☆歌劇 レヴュースタァライト', scope: 'track', category: '企划'});
    const singerTagId = (name, id) => {
        const normalized = name.trim().normalize('NFKC');
        const sameName = tags.filter(item => ['track', 'songVersion', 'custom'].includes(item.scope) && item.name?.trim().normalize('NFKC') === normalized);
        const existing = sameName.find(item => item.id.startsWith('performer-') || item.category === '歌手/乐队' || item.sidebarGroup === '歌手/乐队') || sameName[0];
        if (existing) {
            existing.sidebarScope = 'song';
            existing.sidebarGroup = '歌手/乐队';
            return existing.id;
        }
        tags.push({id, name, scope: 'songVersion', category: '歌手/乐队'});
        return id;
    };
    const groupIds = new Map();
    for (const [index, song] of window.NICOKARA_LOCAL_REVUE.entries()) {
        if (!song?.title || !song?.group) continue;
        const groupId = groupIds.get(song.group) || `revue-group:${groupIds.size + 1}`;
        if (!groupIds.has(song.group)) {
            groupIds.set(song.group, groupId);
            if (!tags.some(item => item.id === groupId))
                tags.push({id: groupId, name: song.group, scope: 'track', category: song.performerConfirmed ? '系列与组合' : '来源分类'});
        }
        const trackId = `revue-local:${index + 1}`;
        if (tracks.some(item => item.id === trackId)) continue;
        const metadata = song.performerConfirmed ? null : song.metadata;
        tracks.push({id: trackId, title: song.title, aliases: [], note: '手动曲目清单；本地待核对', tagIds: [projectId, groupId]});
        const performerId = `performer-${groupId}`;
        if (song.performerConfirmed && !tags.some(item => item.id === performerId))
            tags.push({id: performerId, name: song.group, scope: 'songVersion'});
        const credits = metadata?.status === 'confirmed' ? metadata.credits : [];
        const creditTagIds = [];
        for (const credit of credits) {
            creditTagIds.push(singerTagId(credit.character, `performer-revue-character:${encodeURIComponent(credit.character)}`));
            creditTagIds.push(singerTagId(credit.voiceActor, `performer-revue-voice-actor:${encodeURIComponent(credit.voiceActor)}`));
        }
        const versionId = `${trackId}:version`;
        versions.push({id: versionId, trackId, displayName: credits.length ? credits.map(item => item.character).join('、') : song.performerConfirmed ? song.group : '演唱者待核对', tagIds: credits.length ? [...new Set(creditTagIds)] : song.performerConfirmed ? [performerId] : [], note: '本地预览，未核验具体演唱版本'});
        for (const resource of song.resources || []) {
            if (videos.some(video => video.songVersionId === versionId && video.url === resource.url)) continue;
            videos.push({...resource, songVersionId: versionId});
        }
    }
}

const importedDurationByUrl = new Map((imported?.videos || []).map(video => [video.url, video.duration]));

if (!preserveExistingResources)
    videos.forEach(video => { if (!video.duration && importedDurationByUrl.get(video.url))
        video.duration = importedDurationByUrl.get(video.url); });

function normalizeVideoMetadata() { for (const video of videos) {
    const match = String(video.note || '').match(/^UP主[：:]\s*(.+)$/);
    if (match) {
        if (!video.uploader)
            video.uploader = match[1].trim();
        video.note = '';
    }
} }

function normalizeTagMetadata() { tags.forEach(item => { if(item.userEdited||item.sidebarScope)return; if (item.id === 'custom-time-anomaly')
    item.scope = 'video';
else if (item.id?.startsWith('custom-'))
    item.scope = 'custom'; }); }

function screenDurationTags() { const added = window.NicokaraVocalTags.screenVideoDurations(preserveExistingResources ? videos.filter(video => pendingDurationResources.has(video)) : videos); if (videos.some(video => (video.tagIds || []).includes('custom-time-anomaly')) && !tags.some(tag => tag.id === 'custom-time-anomaly'))
    tags.push({ id: 'custom-time-anomaly', name: '时间异常', scope: 'video' }); return added; }

if (!preserveExistingResources)
    normalizeTagMetadata();

if (!preserveExistingResources)
    normalizeVideoMetadata();

const removedVideoTags = new Set(['full', 'short', 'mv']);

if (!preserveExistingResources)
    videos.forEach(video => { video.tagIds = (video.tagIds || []).filter(id => !removedVideoTags.has(id)); });

if (!preserveExistingResources)
    for (let i = tags.length - 1; i >= 0; i--)
        if (removedVideoTags.has(tags[i].id))
            tags.splice(i, 1);

// One-time migration for the direct data cleanup requested on 2026-10-01.
const directDataRevision = '2026-10-01-kanna-pig-v1';

if (!preserveExistingResources && localStorage.getItem('nicokara-data-revision') !== directDataRevision) {
    const resourceCounts = new Map();
    for (const video of videos)
        resourceCounts.set(video.songVersionId, (resourceCounts.get(video.songVersionId) || 0) + 1);
    for (let i = videos.length - 1; i >= 0; i--) {
        const video = videos[i];
        if (video.note === 'UP主：KannaTokiba' && resourceCounts.get(video.songVersionId) > 1)
            videos.splice(i, 1);
    }
    localStorage.setItem('nicokara-data-revision', directDataRevision);
}

const performerFixRevision = '2026-10-01-glitter-green-v1';

if (!preserveExistingResources && localStorage.getItem('nicokara-performer-fix') !== performerFixRevision) {
    const wrongIds = new Set(tags.filter(item => item.scope === 'songVersion' && (item.name === 'Glitter' || item.name === 'Green')).map(item => item.id));
    let combined = tags.find(item => item.scope === 'songVersion' && item.name === 'Glitter*Green');
    if (!combined) {
        combined = { id: 'performer-6-glitter-green', name: 'Glitter*Green', scope: 'songVersion' };
        tags.push(combined);
    }
    for (const version of versions)
        if (version.displayName === 'Glitter*Green')
            version.tagIds = [combined.id];
    const usedIds = new Set(versions.flatMap(version => version.tagIds));
    for (let i = tags.length - 1; i >= 0; i--)
        if (wrongIds.has(tags[i].id) && !usedIds.has(tags[i].id))
            tags.splice(i, 1);
    localStorage.setItem('nicokara-performer-fix', performerFixRevision);
}

const retagRevision = '2026-10-01-retag-after-270-v3';

if (!preserveExistingResources && localStorage.getItem('nicokara-retag-revision') !== retagRevision) {
    const localVersionNumbers = new Map(versions.map(version => [version.id, Number(String(version.trackId).replace('GARUPA-', ''))])), importedByUrl = new Map((imported?.videos || []).map(video => [video.url, video])), managedTags = new Set(['on', 'off', 'live']);
    for (const video of videos) {
        if ((localVersionNumbers.get(video.songVersionId) || 0) <= 712)
            continue;
        const updated = importedByUrl.get(video.url);
        if (!updated)
            continue;
        video.tagIds = [...video.tagIds.filter(id => !managedTags.has(id)), ...updated.tagIds.filter(id => managedTags.has(id))];
    }
    localStorage.setItem('nicokara-retag-revision', retagRevision);
}

// Keep song-level data limited to performers. Resource attributes belong to videos only.
const videoOnlyTagIds = new Set(tags.filter(t => t.scope === 'video').map(t => t.id));

if (!preserveExistingResources)
    tracks.forEach(track => { track.tagIds = (track.tagIds || []).filter(id => !videoOnlyTagIds.has(id)); });

if (!preserveExistingResources)
    versions.forEach(version => { version.tagIds = (version.tagIds || []).filter(id => !videoOnlyTagIds.has(id)); });

// Merge the bundled Our Note catalog into an already edited direct-open library.
// Existing songs, versions, videos, and tags remain untouched; only ON IDs and
// entirely new ON songs are copied in.
const ourNoteRevision = '2026-10-01-ournote-v3-original-only';

if (!preserveExistingResources && imported && localStorage.getItem('nicokara-ournote-revision') !== ourNoteRevision) {
    const importedTracks = new Map(imported.tracks.map(track => [track.id, track])), onTrackIds = new Set(imported.tracks.filter(track => track.id.startsWith('ON-')).map(track => track.id)), staleTrackIds = new Set(tracks.filter(track => track.id.startsWith('ON-') && !onTrackIds.has(track.id)).map(track => track.id)), staleVersionIds = new Set(versions.filter(version => staleTrackIds.has(version.trackId)).map(version => version.id));
    for (let i = videos.length - 1; i >= 0; i--)
        if (staleVersionIds.has(videos[i].songVersionId))
            videos.splice(i, 1);
    for (let i = versions.length - 1; i >= 0; i--)
        if (staleVersionIds.has(versions[i].id))
            versions.splice(i, 1);
    for (let i = tracks.length - 1; i >= 0; i--)
        if (staleTrackIds.has(tracks[i].id))
            tracks.splice(i, 1);
    for (const track of tracks) {
        track.additionalIds = (track.additionalIds || []).filter(id => !id.startsWith('ON-') || [...importedTracks.values()].some(item => (item.additionalIds || []).includes(id)));
        const bundled = importedTracks.get(track.id);
        if (bundled?.additionalIds?.length)
            track.additionalIds = [...new Set([...(track.additionalIds || []), ...bundled.additionalIds])];
    }
    const newTracks = imported.tracks.filter(track => track.id.startsWith('ON-') && !tracks.some(item => item.id === track.id));
    const newVersions = imported.versions.filter(version => onTrackIds.has(version.trackId) && !versions.some(item => item.id === version.id));
    const requiredTags = new Set(imported.versions.filter(version => onTrackIds.has(version.trackId)).flatMap(version => version.tagIds));
    for (const performer of imported.performerTags)
        if (requiredTags.has(performer.id) && !tags.some(item => item.id === performer.id))
            tags.push({ ...performer });
    tracks.push(...newTracks.map(track => ({ ...track, aliases: [...(track.aliases || [])], tagIds: [...(track.tagIds || [])] })));
    versions.push(...newVersions.map(version => ({ ...version, tagIds: [...(version.tagIds || [])] })));
    const onVersionIds = new Set(imported.versions.filter(version => onTrackIds.has(version.trackId)).map(version => version.id)), existingVideoKeys = new Set(videos.map(video => `${video.songVersionId}\n${video.url}`));
    for (const video of imported.videos)
        if (onVersionIds.has(video.songVersionId) && !existingVideoKeys.has(`${video.songVersionId}\n${video.url}`)) {
            videos.push({ ...video, tagIds: [...(video.tagIds || [])] });
            existingVideoKeys.add(`${video.songVersionId}\n${video.url}`);
        }
    localStorage.setItem('nicokara-ournote-revision', ourNoteRevision);
}

function fillMissingVocalTags() { let changed = 0; for (const video of videos) {
    if ((video.tagIds || []).some(id => id === 'on' || id === 'off'))
        continue;
    const inferred = tagsFromVideoTitle(String(video.title || '')).filter(id => id === 'on' || id === 'off');
    if (inferred.length === 1) {
        video.tagIds = [...(video.tagIds || []), ...inferred];
        changed++;
    }
} return changed + window.NicokaraVocalTags.inferSiblingVocalTags(videos); }

if (!preserveExistingResources && window.NicokaraVocalTags) {
    if (savedLibrary && !localStorage.getItem('nicokara-vocal-auto-backup-v1'))
        localStorage.setItem('nicokara-vocal-auto-backup-v1', JSON.stringify(savedLibrary));
    fillMissingVocalTags();
}

if (!preserveExistingResources && window.NicokaraVocalTags)
    screenDurationTags();

// The saved library is migrated during startup; avoid rewriting a potentially full localStorage.

let versionsByTrack = new Map(), videosByVersion = new Map(), tagsById = new Map();
let libraryRevision = 0;
const searchTextByVersion = new Map(), filterResultCache = new Map(), tagTrackCounts = new Map(), tagResourceCounts = new Map();
function normalizeProjectLabels() {
    for (const item of tags) if (item.id === 'metadata-project:idolmaster'&&!item.userEdited) {
        item.aliases = [];
        item.name = 'アイドルマスター';
    }
}
function invalidateLibrarySearch() {
    libraryRevision++;
    searchTextByVersion.clear(); filterResultCache.clear();
    normalizeProjectLabels();
    tagsById = new Map(tags.map(item => [item.id, item]));
}

function rebuildIndexes() {
    versionsByTrack = new Map(); videosByVersion = new Map();
    for (const version of versions) {
        if (!versionsByTrack.has(version.trackId)) versionsByTrack.set(version.trackId, []);
        versionsByTrack.get(version.trackId).push(version);
    }
    for (const video of videos) {
        if (!videosByVersion.has(video.songVersionId)) videosByVersion.set(video.songVersionId, []);
        videosByVersion.get(video.songVersionId).push(video);
    }
    invalidateLibrarySearch();
    updateRecordingStatus();
    tagTrackCounts.clear(); tagResourceCounts.clear();
    for (const track of tracks) {
        const related = versionsByTrack.get(track.id) || [];
        if (!related.length) continue;
        const ids = new Set(track.tagIds || []);
        for (const version of related) {
            for (const id of version.tagIds || []) ids.add(id);
            for (const video of videosByVersion.get(version.id) || []) {
                for (const id of video.tagIds || []) ids.add(id);
                if(video.available===false||video.resourceCheck?.status==='unavailable'||(video.tagIds||[]).includes('resource-unavailable'))continue;
                const resourceIds=new Set([...(track.tagIds||[]),...(version.tagIds||[]),...(video.tagIds||[])]);
                for(const id of resourceIds)tagResourceCounts.set(id,(tagResourceCounts.get(id)||0)+1);
            }
        }
        for (const id of ids) tagTrackCounts.set(id, (tagTrackCounts.get(id) || 0) + 1);
    }
}
function updateRecordingStatus() {
    let status = tags.find(item => item.id === 'unrecorded');
    if (!status) { status = {id:'unrecorded',name:'未收录',scope:'track'}; tags.push(status); }
    status.scope='track';if(!status.userEdited)Object.assign(status,{name:'未收录',category:'收录状态'});
    for (const track of tracks) {
        const hasResources = (versionsByTrack.get(track.id) || []).some(version => (videosByVersion.get(version.id) || []).length);
        track.tagIds = (track.tagIds || []).filter(id => id !== 'unrecorded');
        if (!hasResources) track.tagIds.push('unrecorded');
    }
    resolveMergedTagReferences();
}

function cleanupUnusedTags(force = false) { const protectedIds = new Set(editMode ? newCustomTagIds : []), usedIds = new Set([...tracks.flatMap(item => item.tagIds || []), ...versions.flatMap(item => item.tagIds || []), ...videos.flatMap(item => item.tagIds || [])]); for (let index = tags.length - 1; index >= 0; index--)
    if (force && tags[index].id !== 'settings-sidebar-groups' && !protectedIds.has(tags[index].id) && !usedIds.has(tags[index].id))
        tags.splice(index, 1); const availableIds = new Set(tags.map(item => item.id)); selected = selected.filter(id => availableIds.has(id)); }

rebuildIndexes();

let selected = [], query = '', tagQuery = '', page = 'library', editMode = false, editSnapshot = null, draggedTagId = '', adminImportTagIds = [], newCustomTagIds = [], expanded = [], expandedVideos = [], showNewOnly = false, showEditNotes = false, songPage = 1, pageSize = [20, 50, 100, 500, 1000].includes(Number(localStorage.getItem('nicokara-page-size'))) ? Number(localStorage.getItem('nicokara-page-size')) : 50, editTrackId = '', singerExpanded = false, singerPage = 1, countCache = {}, favorites = JSON.parse(localStorage.getItem('nicokara-favorites') || '[]');

let showUnrecordedOnly = false, batchMode = false;

let researching = false, researchStatus = '';

const batchSelectedTrackIds = new Set();
const batchSelectedVideoIds = new Set();

const cloud = window.NikoCloud || { configured: false };

const usernameStorageKey = 'nicokara-username';

function readCachedUsername() { try {
    return (localStorage.getItem(usernameStorageKey) || '').trim();
}
catch {
    return '';
} }

function cacheUsername(username) { try {
    localStorage.setItem(usernameStorageKey, username);
}
catch { } }

function clearCachedUsername() { try {
    localStorage.removeItem(usernameStorageKey);
}
catch { } }

let currentUser = '', adminSession = null;

const libraryDirtyKey = 'nicokara-library-dirty';

let librarySync;
let libraryStorage;

const root = document.getElementById('root');

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[c]));

const norm = s => s.normalize('NFKC').toLowerCase().replace(/[\s·・—_\-/()（）「」『』,，.。]/g, '');

const tag = id => tagsById.get(id) || tags.find(t => t.id === id);

let filterPanelCollapsed = localStorage.getItem('nicokara-filter-collapsed') === null ? !!globalThis.matchMedia?.('(max-width: 700px)').matches : localStorage.getItem('nicokara-filter-collapsed') === 'true';
