// Temporary compatibility entry for bookmarks after the ECS migration.
export default {
  fetch(request) {
    const target = new URL(request.url);
    target.protocol = 'https:';
    target.host = 'nshiro.umi-cv.com';
    return new Response(null, {status: 307, headers: {Location: target.toString(), 'Cache-Control': 'no-store'}});
  }
};
