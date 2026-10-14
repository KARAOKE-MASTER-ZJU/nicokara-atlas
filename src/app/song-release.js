// Date-only metadata: never derive song release dates from video uploads or game unlocks.
(function () {
  function validDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const time = Date.parse(value + 'T00:00:00Z');
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value && value >= '1900-01-01';
  }
  function validUrl(value) {
    if (typeof value !== 'string' || /[\s"'<>]/.test(value)) return false;
    try { return ['http:', 'https:'].includes(new URL(value).protocol); } catch { return false; }
  }
  function validRelease(value) {
    return value === null || !!value && typeof value === 'object' && validDate(value.date)
      && ['manual', 'llfans', 'fujiwarahaji', 'bang-dream-official'].includes(value.source)
      && ['song-release', 'earliest-known-disc'].includes(value.basis)
      && (value.source === 'manual' && !value.sourceUrl || validUrl(value.sourceUrl));
  }
  function assign(track, release) {
    if (!release || !validRelease(release)) return false;
    // Null is an explicit human decision to leave the date unknown.
    if (track.releaseDate === null || track.releaseDate?.source === 'manual') return false;
    if (track.releaseDate && track.releaseDate.source !== release.source) return false;
    // PostgreSQL JSONB reorders keys; compare values rather than serialized property order.
    if (track.releaseDate && ['date', 'source', 'sourceUrl', 'basis'].every(field => track.releaseDate[field] === release[field])) return false;
    track.releaseDate = JSON.parse(JSON.stringify(release));
    return true;
  }
  window.NicokaraSongRelease = {validDate, validUrl, validRelease, assign};
})();
