import fs from 'node:fs';
const source = fs.readFileSync('shared/rules/tag-rules.mjs', 'utf8').replaceAll('export function ', 'function ');
fs.writeFileSync('src/vocal-tags.js', `// Generated from shared/rules/tag-rules.mjs\n(function(){\n${source}\nwindow.NicokaraVocalTags = {inferVideoTags, inferSiblingVocalTags, addExclusiveVideoTag, screenVideoDurations};\n})();\n`);
const search = fs.readFileSync('shared/rules/search-rules.mjs', 'utf8').replaceAll('export function ', 'function ').replaceAll('export const ', 'const ');
fs.writeFileSync('src/search-rules.js', `// Generated from shared/rules/search-rules.mjs\n(function(){\n${search}\nwindow.NicokaraSearchRules = {matchesSongTitle, matchedKaraokeKeywords, resourceIdentity};\n})();\n`);
const attribution = fs.readFileSync('shared/rules/resource-attribution.mjs','utf8').replace(/^import .*;\r?\n/gm,'').replaceAll('export function ','function ');
const additions = fs.readFileSync('shared/rules/new-resource-rules.mjs', 'utf8').replace(/^import .*;\r?\n/gm, '').replaceAll('export function ', 'function ');
fs.writeFileSync('src/new-resource-rules.js', `// Generated from shared/rules/new-resource-rules.mjs\n(function(){\nconst {matchesSongTitle, matchedKaraokeKeywords, resourceIdentity} = window.NicokaraSearchRules;\nconst {inferVideoTags, inferSiblingVocalTags, screenVideoDurations} = window.NicokaraVocalTags;\n${attribution}\n${additions}\nwindow.NicokaraNewResources = {prepareNewResourceParts, prepareAssignedResourceParts, tagNewResources, isExistingResource, videoSourceTags, planSourceImport, sourceImportCandidates, sourceCandidateQuery, extractResourceSongTitle};\n})();\n`);

fs.writeFileSync('worker/search-rules.mjs', fs.readFileSync('shared/rules/search-rules.mjs','utf8'));

const ktvTitle = fs.readFileSync('shared/rules/ktv-title.mjs','utf8').replace('export function ', 'function ');
fs.writeFileSync('src/app/ktv/ktv-title.js', `// Generated from shared/rules/ktv-title.mjs\n(function(){\n${ktvTitle}\nglobalThis.AtlasKtvTitle = {normalize: normalizeKtvTitle};\n})();\n`);
