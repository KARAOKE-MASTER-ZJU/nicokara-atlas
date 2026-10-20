import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {extractResourceSongTitle} from '../shared/rules/resource-attribution.mjs';
import {planSourceImport,sourceImportCandidates} from '../shared/rules/new-resource-rules.mjs';

// Public captions and final song associations sampled from reviewed production
// resources on 2026-10-20. No account or session data belongs in these fixtures.
const samples=[
 {bv:'BV11brvByEZM',song:'きっと青春が聞こえる',artist:"μ's",title:"【 カラオケ 】【 μ's 】《LoveLive!》TV动画第一季片尾曲きっと青春が聞こえる μ's (On Vocal)",part:'NOZOMI Mix.ver'},
 {bv:'BV1mo63B5E1v',song:'どんなときもずっと',artist:"μ's",title:"【 カラオケ 】《LoveLive!》TV动画第二季片尾曲どんなときもずっとμ's (On Vocal)"},
 {bv:'BV1VZUNBfE5B',song:'ヒバナ-Reloaded-',artist:'Roselia',title:'【ニコカラ】ヒバナ -Reloaded - Roselia【假名注音】【on vocal】'},
 {bv:'BV1PEC9YkEU2',song:'Singing “OURS”',artist:'Roselia',title:'【纯K投屏/自用】Singing “OURS”-Roselia'},
 {bv:'BV1g3yKBLECo',song:'紅蓮の弓矢',artist:'Linked Horizon',title:'【ニコカラ】紅蓮の弓矢『进击的巨人第一季OP1 | HiRes·4K60帧 | Linked Horizon | 卡拉OK字幕』',part:'off 和声版'},
 {bv:'BV1Wcx6zNEMT',song:'怪物',artist:'YOASOBI',title:'【ニコカラ】怪物『BEASTARS（动物狂想曲）第二季 OP | HiRes·4K60帧 | YOASOBI | 卡拉OK字幕』',part:'off vocal'},
 {song:'Moonrise Belief',artist:'如月千早',title:'【ニコカラ/纯k自用】Moonrise Belief ML9th DAY2'},
 {song:'REACH THE SKY',artist:'舞浜歩',title:'【ニコカラ/纯k自用】REACH THE SKY ML9th DAY2'},
 {song:'未来の僕らは知ってるよ',artist:'Aqours',title:'【 カラオケ 】未来の僕らは知ってるよAqours (On Vocal)',part:'Aqours-second'},
 {song:'メッセージ',artist:'大橋彩香、原紗友里、福原綾香',title:'【 カラオケ 】【 偶灰 】《偶像大师 灰姑娘女孩》 EDメッセージ 大橋彩香/原紗友里/福原綾香 (On Vocal)',part:'One P.ver'},
 {song:'soldier game',artist:'Pile、三森すずこ、南條愛乃',title:'【 カラオケ 】【 μ\'s 】soldier game Pile/三森すずこ/南條愛乃 (On Vocal)',part:'Soldier game zimu'},
 {song:'告白日和、です！',artist:'内田彩、久保ユリカ',title:'【 カラオケ 】【 μ\'s 】【 花鸟市场 】告白日和、です！内田彩/久保ユリカ（ On Vocal & Off Vocal ）',part:'On Vocal'},
 {song:'ロミオとシンデレラ',artist:'doriko、初音ミク',title:'【 カラオケ 】【 VOCALOID】 (罗密欧与辛德瑞拉) ロミオとシンデレラ doriko/初音ミク (On Vocal & Off Vocal)',part:'Off Vocal'},
 {bv:'BV1QV411r7mv',song:'粉雪',artist:'レミオロメン',title:'粉雪 -【一公升的眼泪】插曲レミオロメン 个人卡拉OK用 練習用制作カラオケ',part:'2020-05-23 09-45-45_1_1'},
 {bv:'BV1qKj96dEbV',song:'聿日箋秋',artist:'MyGO!!!!!',title:'【ビリカラ/自用投屏】聿日箋秋 - MyGO!!!!!',part:'32D56040-DFD2-447f-83BD-80D598B42941'},
];

test('reviewed captions extract songs and retain main-title fallback for format/export pages',()=>{
 const tracks=samples.map((s,i)=>({id:'s'+i,title:s.song,aliases:[]}));
 const versions=samples.map((s,i)=>({id:'v'+i,trackId:'s'+i,displayName:s.artist}));
 for(const [index,sample] of samples.entries()){
  const extracted=extractResourceSongTitle(sample.title,tracks,versions);
  assert.equal(extracted.title,sample.song,sample.title);
  const item={title:sample.title,parts:[{page:1,part:sample.part||sample.title}]};
  assert.equal(planSourceImport(tracks,item,versions)[0]?.trackId,'s'+index,sample.title);
 }
});

test('unknown quoted song is extracted independently of catalogue, preserving its punctuation',()=>{
 const caption='【卡拉OK/拯救纯K】22/7「11人が集まった理由-Off Vocal-」 Hi-Res 96/24';
 const extracted=extractResourceSongTitle(caption,[{id:'re',title:'RE:'}]);
 assert.equal(extracted.status,'extracted');
 assert.equal(extracted.title,'11人が集まった理由');
 assert.deepEqual(extracted.candidateIds,[]);
 const track={id:'butterfly',title:'蝶になってみませんか'};
 assert.equal(extractResourceSongTitle('【卡拉OK】「蝶になってみませんか(Instrumental)」 Hi-Res 48/24',[track]).title,track.title);
 const versioned={id:'versioned',title:'春日影(MyGO!!!!! ver.)'};
 assert.equal(extractResourceSongTitle('【ニコカラ】「春日影(MyGO!!!!! ver.)」',[versioned]).title,versioned.title);
});

test('automatic short-name candidates require complete song evidence, not quality, artist or a longer title',()=>{
 for(const [title,song] of [
  ['Hi-Res 96/24','RE:'],['【ニコカラ】「Circle of the Revue」 Hi-Res 96/24','RE:'],
  ['【ニコカラ】「約束タワー」','約束'],['【ニコカラ】「Star Divine」','Star!!'],
  ['【ニコカラ】「ONENESS HARMONY」','ONENESS'],['【ニコカラ】「夜顔の告白」','顔'],
  ['【ニコカラ】「RAIN」','R'],['【ニコカラ】「LOVE」','LIVE'],
 ]){
  const tracks=[{id:'target',title:song,aliases:[]}];
  assert.deepEqual(sourceImportCandidates(tracks,title,{automatic:true}),[],title);
 }
 for(const song of ['RE:','R','愛','約束','Star!!']){
  const tracks=[{id:'target',title:song,aliases:[]}];
  assert.equal(sourceImportCandidates(tracks,`【ニコカラ】「${song}」 Off Vocal`,{automatic:true})[0]?.track.id,'target',song);
 }
 const tracks=[{id:'shortAlias',title:'Long official title',aliases:['R']}];
 assert.deepEqual(sourceImportCandidates(tracks,'【ニコカラ】「RAIN」',{automatic:true}),[]);
 assert.equal(sourceImportCandidates(tracks,'【ニコカラ】「R」',{automatic:true})[0]?.track.id,'shortAlias');
});

test('automatic typo suggestions use isolated song fields; manual partial search remains available',()=>{
 const tracks=[{id:'snow',title:'Snow halation'},{id:'cutie',title:'Cutie Panther'}];
 assert.deepEqual(sourceImportCandidates(tracks,'Snow',{automatic:true}),[]);
 assert.equal(sourceImportCandidates(tracks,'Snow')[0].track.id,'snow');
 assert.equal(sourceImportCandidates(tracks,'【ニコカラ】「Cutie Panter (off Vocal)」 Hi-Res 96/24',{automatic:true})[0]?.track.id,'cutie');
 assert.deepEqual(sourceImportCandidates(tracks,'Unknown Artist - opaque export label',{automatic:true}),[]);
 assert.equal(extractResourceSongTitle('Unknown Artist - opaque export label',tracks).status,'unparsed');
});

test('a missing alias or conflicting part is kept for review rather than translated or forced to the parent',()=>{
 const tracks=[{id:'a',title:'ススメ→トゥモロウ'},{id:'b',title:'Other song'}];
 assert.deepEqual(extractResourceSongTitle('【カラオケ】Susume Tomorrow(前进吧→tomorrow)',tracks).candidateIds,[]);
 assert.equal(planSourceImport(tracks,{title:'【ニコカラ】ススメ→トゥモロウ',parts:[{page:1,part:'Other song'}]})[0].reason,'conflicting-song');
 assert.equal(planSourceImport(tracks,{title:'【ニコカラ】ススメ→トゥモロウ',parts:[{page:1,part:'Unknown Artist - Unknown song'}]})[0].reason,'uncertain-part-credit');
 assert.equal(planSourceImport(tracks,{title:'【ニコカラ】ススメ→トゥモロウ',parts:[{page:1,part:'「Another unknown song」'}]})[0].reason,'uncertain-part-credit');
});

test('generated browser extraction and automatic candidate rules match the server module',()=>{
 const context=vm.createContext({window:{}});
 for(const file of ['src/search-rules.js','src/vocal-tags.js','src/new-resource-rules.js'])vm.runInContext(fs.readFileSync(file,'utf8'),context);
 const tracks=[{id:'re',title:'RE:'},{id:'song',title:'蝶になってみませんか'}];
 for(const title of ['【ニコカラ】「RE:」 Off Vocal','【卡拉OK】「蝶になってみませんか(Instrumental)」 Hi-Res 48/24','Hi-Res 96/24']){
  assert.deepEqual(JSON.parse(JSON.stringify(context.window.NicokaraNewResources.extractResourceSongTitle(title,tracks))),extractResourceSongTitle(title,tracks));
  assert.deepEqual(JSON.parse(JSON.stringify(context.window.NicokaraNewResources.sourceImportCandidates(tracks,title,{automatic:true}))),sourceImportCandidates(tracks,title,{automatic:true}));
 }
});

test('review cards recompute automatic suggestions and do not revive stale short-name candidates',()=>{
 const context=vm.createContext({window:{},tracks:[{id:'re',title:'RE:'},{id:'snow',title:'Snow halation'}],versions:[]});
 for(const file of ['src/search-rules.js','src/vocal-tags.js','src/new-resource-rules.js','src/app/imports/collection-import.js','src/app/imports/source-import.js'])vm.runInContext(fs.readFileSync(file,'utf8'),context);
 const title='【卡拉OK】22/7「11人が集まった理由-Off Vocal-」 Hi-Res 96/24';
 const payload={item:{title},part:{part:title},candidateIds:['re']};
 assert.equal(context.importReviewCandidateOptions(payload).length,0);
 assert.equal(context.importReviewCandidateOptions(payload,'RE:')[0].track.id,'re');
 assert.equal(context.importReviewCandidateOptions(payload,'Snow')[0].track.id,'snow');
 // A cached manual prefix query must never be reused in automatic mode.
 assert.equal(context.cachedImportReviewCandidates('Snow',true).length,0);
});
