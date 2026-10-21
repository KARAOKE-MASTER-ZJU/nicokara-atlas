export const resourcePreferenceSchema = `CREATE TABLE IF NOT EXISTS user_resource_preferences (
  profile_id uuid NOT NULL, track_id text NOT NULL, video_id text NOT NULL,
  PRIMARY KEY (profile_id, track_id)
)`;

export async function listResourcePreferences(pool, userId) {
  const result = await pool.query('SELECT track_id,video_id FROM user_resource_preferences WHERE profile_id=$1', [userId]);
  return Object.fromEntries(result.rows.map(row => [row.track_id, row.video_id]));
}

export async function setResourcePreference(pool, userId, input) {
  const {trackId, videoId} = input || {};
  const validId = id => typeof id === 'string' && id.length > 0 && id.length <= 256;
  if (!validId(trackId) || (videoId !== null && !validId(videoId)))
    throw Object.assign(new Error('请选择歌曲和资源'), {status:400});
  if (videoId === null) {
    await pool.query('DELETE FROM user_resource_preferences WHERE profile_id=$1 AND track_id=$2', [userId, trackId]);
  } else {
    // Validate membership and save in one statement against the current shared library.
    const result = await pool.query(`INSERT INTO user_resource_preferences(profile_id,track_id,video_id)
      SELECT $1,$2,$3 FROM library_state l WHERE l.id='main' AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(l.data->'videos') AS video(value)
        JOIN jsonb_array_elements(l.data->'versions') AS version(value) ON version.value->>'id'=video.value->>'songVersionId'
        WHERE video.value->>'id'=$3 AND version.value->>'trackId'=$2)
      ON CONFLICT(profile_id,track_id) DO UPDATE SET video_id=EXCLUDED.video_id RETURNING video_id`, [userId, trackId, videoId]);
    if (!result.rows.length) throw Object.assign(new Error('资源已删除或已移到其他歌曲，请刷新后重试'), {status:409});
  }
  return {trackId, videoId};
}
