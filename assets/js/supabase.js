
(() => {
  const C = window.INSTAHUB_CONFIG || {};
  let client;

  window.ihSupabase = () => {
    if (client) return client;

    if (!window.supabase?.createClient) {
      throw new Error('Supabase library is unavailable. Check internet connection.');
    }

    if (
      !C.supabaseUrl ||
      !C.supabasePublishableKey ||
      C.supabasePublishableKey.startsWith('sb_secret_')
    ) {
      throw new Error('Invalid public Supabase configuration. Use the sb_publishable_ key.');
    }

    client = window.supabase.createClient(
      C.supabaseUrl,
      C.supabasePublishableKey,
      {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true
        }
      }
    );

    return client;
  };
})();
