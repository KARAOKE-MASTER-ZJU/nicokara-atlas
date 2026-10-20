import fs from 'node:fs';
function patch(s){
 s='let resourceTagsHidden = false;\n'+s;
 const insert='<button type="button" data-toggle-labels aria-pressed="${resourceTagsHidden}">${resourceTagsHidden ? \'显示标签\' : \'隐藏标签\'}</button>';
 s=s.replace('<div class="library-view-tools"><button','<div class="library-view-tools">'+insert+'<button');
 s=s.replace('function render() {','function render() {');
 s=s.replace('    bind();','    root.querySelector(\'[data-toggle-labels]\')?.addEventListener(\'click\', () => { resourceTagsHidden = !resourceTagsHidden; render(); });\n    bind();');
 const start=s.indexOf('sortedTagIds = v.tagIds.filter(');const end=s.indexOf('; if (!editMode)',start);
 if(start<0||end<0)throw Error('Video tags anchor missing');
 s=s.slice(0,start)+"sortedTagIds = [...new Set(v.tagIds)].filter(id => tag(id)).sort((a, b) => Number(['on','off'].includes(a)) - Number(['on','off'].includes(b)) || tag(a).name.localeCompare(tag(b).name, 'en', { sensitivity: 'base' }))"+s.slice(end);
 const old='<span class="video-tags">${sortedTagIds.map(x => `<span class="mini-tag dark">${esc(tag(x).name)}</span>`).join(\'\')}</span>';
 const replacement='${resourceTagsHidden ? \'\' : `<span class="video-tags"><span class="video-tag-details">${sortedTagIds.filter(x => ![\'on\',\'off\'].includes(x)).map(x => `<span class="mini-tag dark">${esc(tag(x).name)}</span>`).join(\'\')}</span><span class="video-vocal-tags">${sortedTagIds.filter(x => [\'on\',\'off\'].includes(x)).map(x => `<span class="mini-tag dark">${esc(tag(x).name)}</span>`).join(\'\')}</span></span>`}';
 if(!s.includes(old))throw Error('Tags markup anchor missing');s=s.replace(old,replacement);
 s=s.replace("return [...new Set(ids)].filter(id => typeof selected !== 'undefined' && selected.includes(id) && tag(id));","return resourceTagsHidden ? [] : [...new Set(ids)].filter(id => tag(id));");
 if(!s.includes('data-toggle-labels'))throw Error('Toggle missing');return s;
}
for(const [input,output] of [['src/app/core/view.js','src/app/core/view.js'],['outputs/online-standalone-before-tags.js','outputs/online-standalone-tags.js']])fs.writeFileSync(output,patch(fs.readFileSync(input,'utf8')));
