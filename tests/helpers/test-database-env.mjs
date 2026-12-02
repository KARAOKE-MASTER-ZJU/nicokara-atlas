// Imported by every real-PostgreSQL check, including direct node invocations.
// Never fall back to DATABASE_URL inherited from a production shell.
export function testDatabaseUrl(env = process.env) {
  const value = env.ATLAS_TEST_DATABASE_URL;
  if (!value)
    throw new Error(
      "ATLAS_TEST_DATABASE_URL is required; use a disposable local atlas_test database. DATABASE_URL is never used by tests.",
    );
  const url = new URL(value);
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    !/^\/atlas_test(?:_[a-z0-9_]+)?$/.test(url.pathname) ||
    url.search ||
    url.hash
  )
    throw new Error(
      "Database tests require a loopback atlas_test database without query options",
    );
  return value;
}
process.env.DATABASE_URL = testDatabaseUrl();
