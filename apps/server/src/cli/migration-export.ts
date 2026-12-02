export interface MigrationExport {
  format: string;
  library_state: { data: unknown; updated_at: string }[];
  admin_users: { user_id: string }[];
  profiles: { id: string; username: string; created_at: string }[];
  user_favorites: { profile_id: string; item_id: string; created_at: string }[];
}
export interface MigratedAdmin {
  id: string;
  email: string;
  password_hash: string;
}
