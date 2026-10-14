const PUBLIC_LIBRARY_URL = 'https://nshiro.umi-cv.com/api/library';

export async function loadPublicLibrary(fetchImpl = fetch) {
  const response = await fetchImpl(PUBLIC_LIBRARY_URL, {
    method: 'GET',
    headers: {Accept: 'application/json'},
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`Public library returned ${response.status}`);
  const payload = await response.json();
  const data = payload?.data;
  if (!data || !['tags', 'tracks', 'versions', 'videos'].every(key => Array.isArray(data[key])))
    throw new Error('Public library response is incomplete');
  return data;
}
