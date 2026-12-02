// Title normalization copied from StarFreedomX/ktv-song-web frontend/src/utils.js.
// https://github.com/StarFreedomX/ktv-song-web/blob/master/frontend/src/utils.js
/* MIT License
Copyright (c) 2025 StarFreedomX
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:
The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.
THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE. */
export function normalizeKtvTitle(rawTitle: string | null | undefined) {
    let title = (rawTitle || "").trim();
    if (!title) return '';

    // 先剥掉 B 站分享文案完整包裹标题的最外层【】，保留内部标签。
    if (title.startsWith('【')) {
        let depth = 0;
        for (let i = 0; i < title.length; i++) {
            if (title[i] === '【') depth++;
            if (title[i] === '】') depth--;
            if (depth === 0) {
                if (i === title.length - 1) title = title.slice(1, -1).trim();
                break;
            }
        }
    }

    // 只删除末尾的 B 站分享后缀，兼容连字符两侧的空白。
    title = title.replace(/\s*-\s*哔哩哔哩(?:番剧)?\s*$/i, '').trim();

    const blacklist = /(ニコカラ|on[ /]?vocal|off[ /]?vocal|on\/off vocal|假名|字幕|罗马音|和声伴奏|纯k投屏|自用|完整版MV|KTV字幕|KTV|Karaoke|搬运|カラオケ|nicokara|卡拉OK|歌词|分唱)/gi;

    function cleanTitleNested(inputTitle: string) {
        const brackets: Record<string, string> = { '】': '【', ']': '[', ')': '(', '）': '（', '』': '『', '」': '「' };
        const leftBrackets = Object.values(brackets);

        const chars = (inputTitle || '').split('');
        const stack: {type: string; index: number}[] = [];
        for (let i = 0; i < chars.length; i++) {
            const char = chars[i];

            if (leftBrackets.includes(char)) {
                stack.push({ type: char, index: i });
            } else if (brackets[char]) {
                let lastMatchIdx = -1;
                for (let j = stack.length - 1; j >= 0; j--) {
                    if (stack[j].type === brackets[char]) {
                        lastMatchIdx = j;
                        break;
                    }
                }

                if (lastMatchIdx !== -1) {
                    const left = stack.splice(lastMatchIdx, 1)[0];
                    const start = left.index;
                    const end = i;

                    const currentContent = chars.slice(start, end + 1).join('');

                    blacklist.lastIndex = 0;
                    if (blacklist.test(currentContent)) {
                        for (let k = start; k <= end; k++) {
                            chars[k] = "";
                        }
                    }
                }
            }
        }

        let result = chars.join('');

        const emptyBrackets = /(\(\s*\)|\[\s*]|【\s*】|（\s*）|『\s*』|「\s*」)/g;
        while (emptyBrackets.test(result)) {
            result = result.replace(emptyBrackets, '');
        }

        return result.replace(/\s+/g, ' ').trim();
    }

    title = cleanTitleNested(title);
    title = title.replace(blacklist, "");
    return title.replace(/\s+/g, ' ').trim();
}
