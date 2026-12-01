// wishwash – Konfiguration
// ---------------------------------------------------------------
// Werte findest du im Supabase-Dashboard unter
//   Project Settings → API (bzw. "Data API" / "API Keys").
//
// Der anon-/publishable-Key ist ÖFFENTLICH und darf ins Repo.
// Die Sicherheit kommt aus Row Level Security in der Datenbank.
//
// NIEMALS den service_role-/secret-Key hier eintragen!
// ---------------------------------------------------------------
window.WISHWASH_CONFIG = {
  supabaseUrl: 'https://kucrglvifsdaaoccvkrh.supabase.co',
  supabaseAnonKey: 'sb_publishable_pdIZVMbvX3WHiY34usHgTg_sYkjNkfr',

  // Login mit Benutzernamen: "MMuster" wird intern zu "mmuster@wishwash.local".
  // Muss zu member_login_email() in supabase/schema.sql passen.
  usernameDomain: 'wishwash.local'
};

