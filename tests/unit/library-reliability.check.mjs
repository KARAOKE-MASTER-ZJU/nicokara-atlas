import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const clone = value => JSON.parse(JSON.stringify(value));
const library = () => ({tags: [{id: 'on', name: 'On Vocal', scope: 'video'}], tracks: [{id: 'song', title: 'Test', aliases: [], tagIds: []}], versions: [{id: 'version', trackId: 'song', displayName: 'Singer', tagIds: []}], videos: [{id: 'video', songVersionId: 'version', title: 'Video', url: 'https://www.bilibili.com/video/BVtest/', duration: '3:30', tagIds: ['on'], uploader: 'Test', note: 'Note'}]});
test('ECS browser adapter sends the expected version and preserves conflict errors', async () => {
    const calls=[];
    const context=vm.createContext({window:{NICOKARA_CLOUD_CONFIG:{provider:'ecs',apiBase:''}},AbortSignal,fetch:async(url,options)=>{
        calls.push({url,options});
        if(options.method==='PUT')return {ok:false,status:409,json:async()=>({code:'LIBRARY_CONFLICT',message:'changed'})};
        return {ok:true,status:200,json:async()=>({data:library(),version:'ecs-1'})};
    }});
    vm.runInContext(fs.readFileSync('src/cloud.js','utf8'),context);
    const cloud=context.window.NikoCloud;
    const remote=await cloud.loadLibraryState();
    assert.equal(remote.version,'ecs-1');
    await assert.rejects(cloud.saveLibrary(library(),'admin-session',remote.version),error=>error.code==='LIBRARY_CONFLICT');
    assert.equal(calls[1].url,'/api/library');
    assert.equal(JSON.parse(calls[1].options.body).expectedVersion,'ecs-1');
    assert.equal(calls[1].options.headers.Authorization,'Bearer admin-session');
    assert.throws(()=>cloud.saveLibrary(library(),''),/尚未读取云端版本/);
});
function createSync(cloud, entries = {}) {
    const data = new Map(Object.entries(entries));
    const storage = {getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key)};
    const context = vm.createContext({window: {}, setTimeout: () => 0, clearTimeout() {}});
    vm.runInContext(fs.readFileSync('src/app/sync/sync-controller.js', 'utf8'), context);
    let local = library();
    const states = [];
    const sync = context.window.NicokaraLibrarySync.create({cloud: {configured: true, ...cloud}, storage, getLocal: () => local, applyRemote: value => {local = value;}, onState: value => states.push(value)});
    return {sync, storage, states, setLocal: value => {local = value;}, getLocal: () => local};
}

test('cloud adapter atomically rejects a stale version instead of overwriting the winning writer', async () => {
    let row = {data: library(), updated_at: '2026-10-06T00:00:00.123456+00:00'};
    const calls = [];
    const context = vm.createContext({window: {NICOKARA_CLOUD_CONFIG: {supabaseUrl: 'https://example.test', supabaseAnonKey: 'public'}}, URLSearchParams, AbortSignal, fetch: async (url, options) => {
        calls.push({url, options});
        const query = new URL(url).searchParams;
        if (options.method === 'PATCH') {
            if (query.get('updated_at') !== `eq.${row.updated_at}`) return {ok: true, status: 200, json: async () => []};
            row = {...row, ...JSON.parse(options.body)};
        }
        return {ok: true, status: 200, json: async () => [clone(row)]};
    }});
    vm.runInContext(fs.readFileSync('src/cloud.js', 'utf8'), context);
    const cloud = context.window.NikoCloud;
    const baseline = await cloud.loadLibraryState();
    const winning = library(); winning.tracks[0].title = 'Winner';
    const saved = await cloud.saveLibrary(winning, '', baseline.version);
    assert.notEqual(saved.version, baseline.version);
    await assert.rejects(cloud.saveLibrary(library(), '', baseline.version), error => error.code === 'LIBRARY_CONFLICT');
    await assert.rejects(cloud.saveLibrary(library(), ''), /尚未读取云端版本/);
    assert.equal(row.data.tracks[0].title, 'Winner');
    assert.equal(calls.filter(call => call.options.method === 'POST').length, 0);
});

test('new-library insert races report a conflict and never upsert', async () => {
    let requested;
    const context = vm.createContext({window: {NICOKARA_CLOUD_CONFIG: {supabaseUrl: 'https://example.test', supabaseAnonKey: 'public'}}, URLSearchParams, AbortSignal, fetch: async (url, options) => {
        requested = {url, options};
        return {ok: false, status: 409, json: async () => ({code: '23505'})};
    }});
    vm.runInContext(fs.readFileSync('src/cloud.js', 'utf8'), context);
    await assert.rejects(context.window.NikoCloud.saveLibrary(library(), '', null), error => error.code === 'LIBRARY_CONFLICT');
    assert.equal(requested.options.method, 'POST');
    assert.ok(!requested.options.headers.Prefer.includes('merge-duplicates'));
});

test('pending deletions survive reload when the remote baseline has not changed', async () => {
    let submitted;
    const version = 'version-1';
    const app = createSync({loadLibraryState: async () => ({data: library(), version}), saveLibrary: async (data, token, expected) => {
        assert.equal(expected, version); submitted = clone(data); return {data, version: 'version-2'};
    }}, {'nicokara-library-dirty': '1', 'nicokara-library-baseline': JSON.stringify({version})});
    app.setLocal({tags: [], tracks: [], versions: [], videos: []});
    await app.sync.initialize();
    assert.equal(submitted.tracks.length, 0);
    assert.equal(app.getLocal().tracks.length, 0);
    assert.equal(app.storage.getItem('nicokara-library-dirty'), null);
});

test('unknown or changed baselines keep local edits and do not silently merge', async () => {
    let writes = 0;
    const app = createSync({loadLibraryState: async () => ({data: library(), version: 'new'}), saveLibrary: async () => {writes++;}}, {'nicokara-library-dirty': '1'});
    const local = library(); local.tracks[0].note = 'Unsynced'; app.setLocal(local);
    await app.sync.initialize();
    await app.sync.retry();
    assert.equal(app.sync.state.status, 'conflict');
    assert.equal(writes, 0);
    assert.equal(app.getLocal().tracks[0].note, 'Unsynced');
    assert.equal(app.storage.getItem('nicokara-library-dirty'), '1');
});

test('network failures retain dirty state and retry the same expected version', async () => {
    let failures = true;
    const expectedVersions = [];
    const app = createSync({loadLibraryState: async () => ({data: library(), version: 'v1'}), saveLibrary: async (data, token, version) => {
        expectedVersions.push(version);
        if (failures) throw new Error('offline');
        return {data, version: 'v2'};
    }});
    await app.sync.initialize(); app.sync.markDirty();
    assert.equal(await app.sync.retry(), false);
    assert.equal(app.sync.state.status, 'error');
    assert.equal(app.storage.getItem('nicokara-library-dirty'), '1');
    failures = false;
    assert.equal(await app.sync.retry(), true);
    assert.deepEqual(expectedVersions, ['v1', 'v1']);
    assert.equal(app.sync.state.status, 'synced');
});

test('edits made during a save are serialized with the new baseline', async () => {
    let release;
    const versions = [], snapshots = [];
    const app = createSync({loadLibraryState: async () => ({data: library(), version: 'v1'}), saveLibrary: async (data, token, version) => {
        snapshots.push(clone(data)); versions.push(version);
        if (snapshots.length === 1) await new Promise(resolve => {release = resolve;});
        return {data, version: `v${snapshots.length + 1}`};
    }});
    await app.sync.initialize();
    app.sync.markDirty(); const saving = app.sync.retry();
    const next = library(); next.tracks[0].note = 'Latest'; app.setLocal(next); app.sync.markDirty();
    release(); await saving;
    assert.deepEqual(versions, ['v1', 'v2']);
    assert.equal(snapshots[0].tracks[0].note, undefined);
    assert.equal(snapshots[1].tracks[0].note, 'Latest');
    assert.equal(app.storage.getItem('nicokara-library-dirty'), null);
});

test('save conflicts retain local edits until the user explicitly chooses the remote library', async () => {
    const app = createSync({loadLibraryState: async () => ({data: library(), version: 'v1'}), saveLibrary: async () => {throw Object.assign(new Error('stale'), {code: 'LIBRARY_CONFLICT'});}});
    await app.sync.initialize(); app.sync.markDirty(); await app.sync.retry();
    assert.equal(app.sync.state.status, 'conflict');
    assert.equal(app.storage.getItem('nicokara-library-dirty'), '1');
    const remote = library(); remote.tracks[0].title = 'Remote';
    await app.sync.useRemote({data: remote, version: 'v2'});
    assert.equal(app.getLocal().tracks[0].title, 'Remote');
    assert.equal(app.sync.state.status, 'synced');
});

test('full JSON backups round-trip metadata, favorites and preferences and reject broken relationships', () => {
    const context = vm.createContext({window: {}, URL});
    vm.runInContext(fs.readFileSync('src/app/library/backup-data.js', 'utf8'), context);
    const api = context.window.NicokaraBackup;
    const source = library();
    const backup = api.create(source, ['song'], {pageSize: 100}, 'User');
    assert.deepEqual(clone(api.parse(clone(backup)).library), source);
    assert.equal(backup.favoritesOwner, 'User');
    const bad = clone(backup); bad.library.videos[0].songVersionId = 'missing';
    assert.throws(() => api.parse(bad), /演唱版本/);
    bad.library.videos[0].songVersionId = 'version'; bad.library.videos[0].url = 'javascript:alert(1)';
    assert.throws(() => api.parse(bad), /HTTP/);
    const duplicate = clone(backup); duplicate.library.tracks.push(clone(duplicate.library.tracks[0]));
    assert.throws(() => api.parse(duplicate), /重复 ID/);
    const future = clone(backup); future.schemaVersion = 2;
    assert.throws(() => api.parse(future), /受支持/);
    const unsafeId = clone(backup); unsafeId.library.tags[0].id = 'on" onclick="alert(1)';
    assert.throws(() => api.parse(unsafeId), /无效/);
    const unsafeUrl = clone(backup); unsafeUrl.library.videos[0].url = 'https://example.test/" onclick="alert(1)';
    assert.throws(() => api.parse(unsafeUrl), /无效字符/);
    assert.equal(source.videos[0].songVersionId, 'version');
});

test('browser application has one top-level definition per function after module assembly', () => {
    const source = fs.readFileSync('src/standalone.js', 'utf8');
    const ast = ts.createSourceFile('standalone.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    assert.equal(ast.parseDiagnostics.length, 0);
    const names = new Set();
    for (const statement of ast.statements) if (ts.isFunctionDeclaration(statement)) {
        assert.ok(!names.has(statement.name.text), `Duplicate function: ${statement.name.text}`);
        names.add(statement.name.text);
    }
});

test('cloud writes wait for durable local edits and stop on storage failure', async () => {
    let writes = 0;
    const app = createSync({loadLibraryState: async () => ({data: library(), version: 'v1'}), saveLibrary: async data => {writes++;return {data,version:'v2'};}});
    await app.sync.initialize();
    app.storage.flush = async () => {throw new Error('local disk full');};
    app.sync.markDirty();
    assert.equal(await app.sync.retry(),false);
    assert.equal(writes,0);
    assert.equal(app.storage.getItem('nicokara-library-dirty'),'1');
    assert.equal(app.sync.state.status,'error');
});
