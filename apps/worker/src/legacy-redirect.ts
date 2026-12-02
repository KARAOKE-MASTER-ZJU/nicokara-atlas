// Permanent compatibility entry for bookmarks after the ECS migration.
export default {
  fetch(request) {
    const target = new URL(request.url);
    target.protocol = "https:";
    target.hostname = "nicokara-atlas.com";
    target.port = "";
    return new Response(null, {
      status: 308,
      headers: { Location: target.toString(), "Cache-Control": "no-store" },
    });
  },
} satisfies ExportedHandler<AtlasRedirectEnv>;
