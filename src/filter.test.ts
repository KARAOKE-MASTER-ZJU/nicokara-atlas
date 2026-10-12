import { describe, expect, it } from 'vitest';
import { initialLibrary } from './data';
import { filterLibrary, normalize } from './filter';

describe('library filtering', () => {
  it('loads the imported CSV catalogue instead of demo records', () => {
    expect(initialLibrary.tracks).toHaveLength(444);
    expect(initialLibrary.videos).toHaveLength(2333);
    expect(initialLibrary.tracks.find(track => track.title === 'Yes! BanG_Dream!')?.id).toBe('GARUPA-1');
  });
  it('finds songs by title and aliases', () => {
    const result=filterLibrary(initialLibrary,'Yes! BanG Dream!',[]);
    expect(result[0].track.title).toBe('Yes! BanG_Dream!');
    expect(result[0].versions[0].videos.length).toBeGreaterThan(0);
  });
  it('normalizes width, case and punctuation', () => {
    expect(normalize('ＰＯＰＰＩＮ・ＰＡＲＴＹ')).toContain('poppin');
  });
});
