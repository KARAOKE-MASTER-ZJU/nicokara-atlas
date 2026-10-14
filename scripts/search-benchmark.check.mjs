import test from 'node:test';
import assert from 'node:assert/strict';
import {sourceCandidateQuery,prepareNewResourceParts,prepareAssignedResourceParts,planSourceImport,resourceFormatLabel} from './new-resource-rules.mjs';
import {matchesSongTitle} from './search-rules.mjs';
import {benchmarkSongs,filterCandidate} from './search-benchmark.mjs';

test('format-only pages use the parent without swallowing another song name',()=>{
 const item={bvid:'BVformat',title:'【ニコカラ】Song Alpha',parts:[{page:1,part:'【off vocal】'},{page:2,part:'原唱+罗马音'},{page:3,part:'Song Beta off vocal'}]};
 assert.equal(sourceCandidateQuery(item,item.parts[0]),item.title);
 assert.equal(sourceCandidateQuery(item,item.parts[1]),item.title);
 assert.equal(sourceCandidateQuery(item,item.parts[2]),'Song Beta off vocal');
 assert.deepEqual(prepareNewResourceParts('Song Alpha',item).map(p=>p.page),[1,2]);
 assert.deepEqual(planSourceImport([{id:'alpha',title:'Song Alpha'},{id:'beta',title:'Song Beta'}],item).map(p=>p.trackId),['alpha','alpha','beta']);
});
test('one-page export filename may use a complete parent title, with global song conflict protection',()=>{
 const tracks=[{id:'alpha',title:'Song Alpha'},{id:'beta',title:'Song Beta'}];
 const item={bvid:'BVexport',title:'【ニコカラ】Song Alpha',parts:[{page:1,part:'render_20261015_final'}]};
 assert.equal(prepareNewResourceParts('Song Alpha',item).length,1);
 assert.equal(planSourceImport(tracks,item)[0].trackId,'alpha');
 item.parts[0].part='Song Beta';assert.equal(planSourceImport(tracks,item)[0].trackId,'beta');
 assert.equal(prepareNewResourceParts('Song Alpha',item).length,0);
 item.parts[0].part='Song Beta.mp4';assert.equal(prepareNewResourceParts('Song Alpha',item).length,0);
 item.parts[0].part='render_Song Beta';assert.equal(prepareNewResourceParts('Song Alpha',item).length,0);
 item.parts.push({page:2,part:'render_02'});assert.equal(prepareNewResourceParts('Song Alpha',item).length,0);
});
test('an artist sharing a song title must not take over its other songs',()=>{
 const tracks=[{id:'ave',title:'Ave Mujica'},{id:'kiss',title:'KiLLKiSS'}];
 const versions=[{trackId:'ave',displayName:'Ave Mujica'},{trackId:'kiss',displayName:'Ave Mujica'}];
 for(const title of ['【ニコカラ】Ave Mujica - KiLLKiSS','【ニコカラ】Ave Mujica「KiLLKiSS」','【Ave Mujica】KiLLKiSS【カラオケ】']){
  assert.equal(planSourceImport(tracks,{title,parts:[{page:1,part:'On Vocal'}]},versions)[0].trackId,'kiss',title);
 }
 assert.equal(planSourceImport(tracks,{title:'【ニコカラ】Ave Mujica - Ave Mujica',parts:[{page:1,part:'On Vocal'}]},versions)[0].trackId,'ave');
 assert.equal(planSourceImport(tracks,{title:'【ニコカラ】自用 动画Ave Mujica ed KiLLKiSS——Ave Mujica',parts:[{page:1,part:'On Vocal'}]},versions)[0].trackId,'kiss');
});
test('credited short titles require a complete known performer',()=>{
 assert(matchesSongTitle('【卡拉OK字幕】栞 by MyGO!!!!! [BanG Dream]','栞',true,['MyGO!!!!!'],false));
 assert(!matchesSongTitle('【卡拉OK字幕】栞 by Unknown [BanG Dream]','栞',true,['MyGO!!!!!'],false));
 assert(!matchesSongTitle('【卡拉OK字幕】栞 by MyGO!!!!!Another','栞',true,['MyGO!!!!!'],false));
});
test('known artist prefixes preserve song boundaries',()=>{
 assert(matchesSongTitle("【カラオケ】Poppin'Party - アニバーサリー",'アニバーサリー',true,["Poppin'Party"],false));
 assert(!matchesSongTitle("【カラオケ】Poppin'Party - アニバーサリー別曲",'アニバーサリー',true,["Poppin'Party"],false));
});
test('benchmark selection excludes unreviewed positives and does not feed reference identities into filters',()=>{
 const library={tracks:[{id:'a',title:'Alpha',tagIds:['bandori-cover']}],versions:[{id:'v',trackId:'a',displayName:'Singer'}],videos:[{songVersionId:'v',platform:'Bilibili',url:'https://www.bilibili.com/video/BVpositive/',tagIds:[]},{songVersionId:'v',platform:'Bilibili',url:'https://www.bilibili.com/video/BVunknown/',tagIds:['pending-review']}]};
 const [song]=benchmarkSongs(library);assert.equal(song.resources.length,1);
 assert(!filterCandidate(song,{bvid:'BVpositive',title:'【ニコカラ】Other',tag:''},'parts'));
});

test('empty singer credits cannot consume punctuation belonging to a song',()=>{
 const tracks=[{id:'hero',title:'－HEROIC ADVENT－'},{id:'unions',title:'“UNIONS” Road'}];
 const versions=[{trackId:'hero',displayName:''},{trackId:'unions',displayName:'Roselia'}];
 assert.equal(planSourceImport(tracks,{title:'【ニコカラ】-HEROIC ADVENT- - Roselia'},versions)[0].trackId,'hero');
 assert.equal(planSourceImport(tracks,{title:'【ニコカラ】“UNIONS” Road - Roselia'},versions)[0].trackId,'unions');
});
test('export labels and translated format names inherit one song, explicit other songs still win',()=>{
 const tracks=[{id:'alpha',title:'Song Alpha'},{id:'beta',title:'Song Beta'}];
 const item={bvid:'BVlabels',title:'【ニコカラ】Song Alpha（译名甲）',parts:[{page:1,part:'译名甲（On）'},{page:2,part:'mix_x264'},{page:3,part:'Song Beta_x264'},{page:4,part:'Song Beta On'}]};
 const plan=planSourceImport(tracks,item);
 assert.deepEqual(plan.map(p=>p.trackId),['alpha','alpha','beta','beta']);
 assert.deepEqual(prepareAssignedResourceParts('alpha',item,plan).map(p=>p.page),[1,2]);
 item.title='【ニコカラ】Song Alpha 合集';assert.equal(planSourceImport(tracks,item)[1].trackId,null);
});
test('joint artist credit does not replace another known song',()=>{
 const tracks=[{id:'song',title:'NO GIRL NO CRY'},{id:'other',title:'Other Song'}];
 const versions=[{trackId:'song',displayName:"Poppin'Party"}];
 assert.equal(planSourceImport(tracks,{title:"【ニコカラ】Poppin'Party x SILENT SIREN - NO GIRL NO CRY"},versions)[0].trackId,'song');
 assert.equal(planSourceImport(tracks,{title:"【ニコカラ】Other Song x Poppin'Party - NO GIRL NO CRY"},versions)[0].trackId,null);
});
test('long-vowel spelling variants require a boundary and never outrank an exact title',()=>{
 const title='二重の虹(ダブル レインボウ)';
 assert.equal(planSourceImport([{id:'a',title}],{title:'【ニコカラ】二重の虹(ダブルレインボー) - Singer'})[0].trackId,'a');
 assert.equal(planSourceImport([{id:'a',title:'コウソング'},{id:'b',title:'コーソング'}],{title:'【ニコカラ】コーソング'})[0].trackId,'b');
 assert.equal(planSourceImport([{id:'a',title:'モンスタードリーム'}],{title:'【ニコカラ】マンスタードリーム'})[0].trackId,null);
});
test('format words that happen to be registered songs still describe the parent page',()=>{
 const tracks=[{id:'a',title:'Song Alpha'},{id:'live',title:'live'}];
 const plan=planSourceImport(tracks,{title:'【ニコカラ】Song Alpha',parts:[{page:1,part:'live'},{page:2,part:'on vocal'}]});
 assert.deepEqual(plan.map(p=>p.trackId),['a','a']);
});

test('unregistered cover credits need explicit credit evidence and cannot consume a known song',()=>{
 const tracks=[{id:'a',title:'Song Alpha'},{id:'b',title:'Song Beta'},{id:'artist',title:'Artist Name'}];
 const versions=[{trackId:'artist',displayName:'Artist Name'}];
 const assign=(title,tags=[])=>planSourceImport(tracks,{title,tags},versions)[0].trackId;
 assert.equal(assign('【ニコカラ】New Singer - Song Alpha (cover)'),'a');
 assert.equal(assign('【ニコカラ】New Singer - Song Alpha',['New Singer']),'a');
 assert.equal(assign('【ニコカラ】Unknown Song - Song Alpha'),null);
 assert.equal(assign('【ニコカラ】Song Beta x New Singer - Song Alpha (cover)'),null);
 assert.equal(assign('【ニコカラ】未登记曲名 - Artist Name'),null);
 assert.equal(assign('【ニコカラ】Unknown Song - Song Alpha',['Song Alpha']),null);
});

test('audio and subtitle labels inherit a unique parent, free-form and named tails do not',()=>{
 const tracks=[{id:'a',title:'Song Alpha'},{id:'b',title:'Song Beta'}];
 const labels=['off vocal -5','On Vocal ±0','off vocal - tv size','off vocal with chorus','假名（合）','男调offvocal(+4)','MV&LIVE并排对比','offvocal_2mix+2','静态图片'];
 for(const part of labels){assert(resourceFormatLabel(part),part);assert.equal(planSourceImport(tracks,{title:'【ニコカラ】Song Alpha',parts:[{page:1,part} ]})[0].trackId,'a',part);}
 assert(!resourceFormatLabel('off vocal Unknown Song'));
 assert.equal(planSourceImport(tracks,{title:'【ニコカラ】Song Alpha',parts:[{page:1,part:'off vocal Song Beta'}]})[0].trackId,'b');
 assert.equal(planSourceImport(tracks,{title:'【ニコカラ】Song Alpha 合集',parts:[{page:1,part:'off vocal -5'}]})[0].trackId,null);
 assert.equal(planSourceImport(tracks,{title:'【ニコカラ】Song Alpha',parts:[{page:1,part:'a completely unrelated song'}]})[0].trackId,null);
});

test('OP context and structured quotes identify the actual song without selecting metadata',()=>{
 const tracks=[{id:'a',title:'Song Alpha'},{id:'b',title:'Other Song'}];
 for(const title of ['【ニコカラ】Some Series OP2 Song Alpha','【ニコカラ】New Singer #22「Song Alpha」','【ニコカラ】世界计划 多彩舞台 Song Alpha - Singer'])assert.equal(planSourceImport(tracks,{title})[0].trackId,'a',title);
 assert.equal(planSourceImport(tracks,{title:'【ニコカラ】Other Song【Song Alpha】'})[0].trackId,'b');
 assert.equal(planSourceImport(tracks,{title:'【ニコカラ】Other Song x Singer「Song Alpha」'})[0].trackId,null);
});

test('page titles retain song identity after vocal prefixes and rendering suffixes',()=>{
 const tracks=[{id:'a',title:'Song Alpha'},{id:'b',title:'Song Beta'}];
 const item={title:'【ニコカラ】Song Alpha',parts:[{page:1,part:'OnVocal Song Beta'},{page:2,part:'Song Beta_4_yurika出力_copy'},{page:3,part:'Song Alpha ニコカラ'},{page:4,part:'Song Alpha_1out'}]};
 assert.deepEqual(planSourceImport(tracks,item).map(p=>p.trackId),['b','b','a','a']);
 const single={title:'【ニコカラ】Song Alpha',parts:[{page:1,part:'studio_video_1748067218336.mp4'}]};
 assert.equal(planSourceImport(tracks,single)[0].trackId,'a');
 single.parts.push({page:2,part:'IMG_0996'});
 assert.deepEqual(planSourceImport(tracks,single).map(p=>p.trackId),[null,null]);
});

test('karaoke tags cannot turn a format block into an artist credit and original punctuation wins',()=>{
 const tracks=[{id:'a',title:'Song Alpha'},{id:'live',title:'live'},{id:'re',title:'Re:birth day'}];
 assert.equal(planSourceImport(tracks,{title:'【卡拉OK/Live】Song Alpha - Singer',tags:['卡拉OK','Live'],parts:[{page:1,part:'on vocal'}]})[0].trackId,'a');
 assert.equal(planSourceImport(tracks,{title:'【ニコカラ】Re_birthday（On vocal）'})[0].trackId,'re');
});

test('quoted albums, franchise names and karaoke news are not song identity evidence',()=>{
 const cases=[
  ['Ray of hope','【ニコカラ】0g - 明透【from 「ray of hope」-全曲同時視聴会-】'],
  ['Freedom','【歌枠】劇場版「機動戦士ガンダムSEED FREEDOM」公開記念！カラオケするぞ'],
  ['Little Busters!','【ニコカラ/纯k投屏】「僕らの旅」- 北沢綾香 《Little Busters!》印象曲'],
  ['新宝島','Perfumeがサカナクション『新宝島』を熱唱！車内がカラオケ状態！？'],
  ['R','(纯K自用）R-15 OP マジヤバもーそうLOVE♥'],
  ['Ave Mujica','【暗黑天国／Ave mujica】纯k投屏自用 ニコカラ']
 ];
 for(const [song,title] of cases)assert.equal(planSourceImport([{id:'target',title:song}],{title,tags:['カラオケ','0g','暗黑天国','劇場版']})[0]?.trackId??null,null,title);
});

test('karaoke streams need subtitle-resource evidence while labelled live karaoke stays eligible',()=>{
 const tracks=[{id:'a',title:'Song Alpha'}];
 assert.equal(planSourceImport(tracks,{title:'【歌枠】Singer「Song Alpha」カラオケ配信',parts:[{page:1,part:'off vocal -5'}]})[0].trackId,null);
 assert.equal(planSourceImport(tracks,{title:'【ニコカラ】Song Alpha (live ver.)',parts:[{page:1,part:'off vocal -5'}]})[0].trackId,'a');
 for(const title of ['【ニコカラ】SteinsGate OP 『Song Alpha』フル','【ニコカラ】ペルソナ3ED 「Song Alpha」'])assert.equal(planSourceImport(tracks,{title})[0].trackId,'a',title);
});
