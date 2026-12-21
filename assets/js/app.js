
(() => {
'use strict';

const C = window.INSTAHUB_CONFIG || {};
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];

const S = {
  db: null,
  user: null,
  isAdmin: false,
  offset: 0,
  category: null,
  loading: false,
  hasMore: true,
  videos: [],
  plans: []
};

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}[c]));

const money = n =>
  `${C.currencySymbol || '₹'}${Number(n || 0).toLocaleString('en-IN')}`;

const slug = s =>
  String(s || '').toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

function db() {
  return S.db || (S.db = ihSupabase());
}

function toast(m) {
  let n = $('#toast');
  if (!n) {
    n = document.createElement('div');
    n.id = 'toast';
    document.body.append(n);
  }
  n.textContent = m;
  n.classList.add('show');
  setTimeout(() => n.classList.remove('show'), 3600);
}

function setBrand() {
  $$('[data-brand]').forEach(x => x.textContent = C.brand || 'Instahub');
  $$('[data-tagline]').forEach(x =>
    x.textContent = C.tagline || 'Unfiltered. Unlocked. Unforgettable.'
  );
  $$('[data-support]').forEach(x => {
    x.textContent = C.supportEmail || 'Support';
    x.href = `mailto:${C.supportEmail || 'support@example.com'}`;
  });
  document.title = `${C.brand || 'Instahub'} · ${C.tagline || ''}`;
}

async function getUser() {
  const { data, error } = await db().auth.getUser();
  if (error) throw error;
  S.user = data.user || null;
  return S.user;
}

async function requireAdmin() {
  const u = await getUser();
  if (!u) throw Error('Please login with the Owner/Admin account.');

  const { data, error } = await db()
    .from('user_roles')
    .select('role')
    .eq('user_id', u.id)
    .eq('role', 'admin')
    .maybeSingle();

  if (error) throw error;
  if (!data) throw Error('This account does not have admin permission.');

  S.isAdmin = true;
  return u;
}

async function getToken() {
  const { data: { session } } = await db().auth.getSession();
  return session?.access_token || '';
}

function workerUrl(path) {
  if (!C.workerUrl) {
    throw Error('API Worker URL missing in assets/js/config.js.');
  }

  let base;
  try {
    base = new URL(C.workerUrl);
  } catch {
    throw Error('Invalid API Worker URL in assets/js/config.js.');
  }

  if (base.protocol !== 'https:') {
    throw Error('API Worker URL must use HTTPS.');
  }

  if (base.hostname.startsWith('client.')) {
    throw Error('Wrong Worker URL: config.js points to the website Worker. Set the separate instahub-api Worker URL.');
  }

  return base.origin + path;
}

async function workerPost(path, body) {
  const token = await getToken();

  const r = await fetch(workerUrl(path), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'authorization': `Bearer ${token}`
    },
    body: JSON.stringify(body)
  });

  const j = await r.json().catch(() => ({
    error: 'Invalid Worker response'
  }));

  if (!r.ok) throw Error(j.error || `Worker error ${r.status}`);
  return j;
}

async function insertAd(slot) {
  const hosts = $$(`[data-ad-slot="${slot}"]`);
  if (!hosts.length) return;

  try {
    const { data, error } = await db()
      .from('ad_slots')
      .select('ad_code,is_enabled')
      .eq('slot_key', slot)
      .eq('is_enabled', true)
      .maybeSingle();

    if (error || !data?.ad_code) return;

    for (const host of hosts) {
      if (host.dataset.adLoaded === '1') continue;

      const frame = document.createElement('iframe');
      frame.className = 'ad-frame';
      frame.title = 'Advertisement';
      frame.loading = 'lazy';
      frame.sandbox = 'allow-scripts allow-popups allow-popups-to-escape-sandbox';
      frame.referrerPolicy = 'no-referrer';

      frame.srcdoc = `<!doctype html>
<html>
<head>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
body{margin:0;background:transparent;overflow:hidden}
img{max-width:100%}
</style>
</head>
<body>${data.ad_code}</body>
</html>`;

      host.replaceChildren(frame);
      host.classList.add('ad-live');
      host.dataset.adLoaded = '1';
    }
  } catch (e) {
    console.warn('Ad slot:', slot, e.message);
  }
}

async function loadAds() {
  const keys = [
    ...new Set($$('[data-ad-slot]').map(x => x.dataset.adSlot))
  ];
  await Promise.all(keys.map(insertAd));
}

function art(i) {
  return `<div class="poster-fallback p${i % 3}"><span>IH</span></div>`;
}

function card(v, i) {
  return `
<article class="post-card">
  <a class="post-poster" href="video.html?id=${encodeURIComponent(v.id)}">
    ${v.thumbnail_url
      ? `<img loading="lazy" src="${esc(v.thumbnail_url)}" alt="${esc(v.title)}">`
      : art(i)}
    <span class="play-dot">▶</span>
  </a>
  <div class="post-copy">
    <small>${esc(v.categories?.name || 'UNCATEGORIZED')}</small>
    <h3>
      <a href="video.html?id=${encodeURIComponent(v.id)}">${esc(v.title)}</a>
    </h3>
    <p>${esc((v.description || '').slice(0, 104))}</p>
  </div>
</article>`;
}

async function loadCategories() {
  const host = $('#category-list');
  if (!host) return;

  const { data, error } = await db()
    .from('categories')
    .select('id,name')
    .eq('is_active', true)
    .order('name');

  if (error) {
    host.innerHTML = '<span class="muted">Categories unavailable</span>';
    return;
  }

  host.innerHTML =
    `<button class="chip active" data-category="all">All</button>` +
    (data || []).map(c =>
      `<button class="chip" data-category="${esc(c.id)}">${esc(c.name)}</button>`
    ).join('');
}

async function loadPosts(reset = false) {
  const host = $('#post-grid');
  if (!host || S.loading) return;

  if (reset) {
    S.offset = 0;
    S.hasMore = true;
    S.videos = [];
    host.innerHTML = '';
  }

  if (!S.hasMore) return;

  S.loading = true;
  $('#more-posts')?.setAttribute('disabled', 'disabled');

  try {
    let q = db()
      .from('videos')
      .select('id,title,description,thumbnail_url,created_at,categories(name)')
      .eq('status', 'published')
      .order('created_at', { ascending: false })
      .range(S.offset, S.offset + (C.pageSize || 20) - 1);

    if (S.category) q = q.eq('category_id', S.category);

    const { data, error } = await q;
    if (error) throw error;

    const rows = data || [];
    S.videos.push(...rows);

    let chunk = '';

    rows.forEach((v, i) => {
      const n = S.offset + i + 1;
      chunk += card(v, i);

      if ([4, 8, 16].includes(n)) {
        const slot = n === 4
          ? 'home_after_4'
          : n === 8
            ? 'home_after_8'
            : 'home_after_16';

        chunk += `<div class="ad-slot grid-ad" data-ad-slot="${slot}"></div>`;
      }
    });

    host.insertAdjacentHTML('beforeend', chunk);

    S.offset += rows.length;
    S.hasMore = rows.length === (C.pageSize || 20);

    if (!S.videos.length) {
      host.innerHTML = '<div class="empty-state">No posts have been published yet.</div>';
    }

    $('#more-posts')?.classList.toggle('hidden', !S.hasMore);
    await loadAds();

  } catch (e) {
    host.insertAdjacentHTML(
      'beforeend',
      `<div class="empty-state">${esc(e.message)}</div>`
    );
  } finally {
    S.loading = false;
    $('#more-posts')?.removeAttribute('disabled');
  }
}

async function login(e) {
  e.preventDefault();
  const f = e.currentTarget;

  try {
    const { error } = await db().auth.signInWithPassword({
      email: f.email.value.trim(),
      password: f.password.value
    });

    if (error) throw error;
    location.href = 'account.html';

  } catch (x) {
    toast(x.message);
  }
}

async function logout() {
  await db().auth.signOut();
  location.href = 'login.html';
}

async function account() {
  const u = await getUser();

  if (!u) {
    location.href = 'login.html';
    return;
  }

  $('#account-email').textContent = u.email;

  const { data, error } = await db()
    .from('subscriptions')
    .select('ends_at,plans(name)')
    .eq('user_id', u.id)
    .eq('status', 'active')
    .gt('ends_at', new Date().toISOString())
    .order('ends_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  $('#member-state').textContent = error
    ? 'Membership status unavailable'
    : data
      ? `Premium · ${data.plans?.name || 'Active'} until ${new Date(data.ends_at).toLocaleDateString()}`
      : 'Standard access';
}

async function loadPlans() {
  const h = $('#plan-list');
  if (!h) return;

  try {
    const { data, error } = await db()
      .from('plans')
      .select('id,name,description,price_inr,duration_days,features')
      .eq('is_active', true)
      .order('price_inr');

    if (error) throw error;

    S.plans = data || [];

    h.innerHTML = S.plans.map(p => `
<article class="plan-card">
  <span class="eyebrow">MEMBERSHIP</span>
  <h3>${esc(p.name)}</h3>
  <div class="plan-price">
    ${money(p.price_inr)}
    <small> / ${p.duration_days} days</small>
  </div>
  <p>${esc(p.description || 'Premium membership access')}</p>
  <button class="btn btn-primary" data-plan="${p.id}">Select plan</button>
</article>`).join('') ||
      '<p class="empty-state">Plans will appear here once configured by the administrator.</p>';

  } catch (e) {
    h.innerHTML = `<p class="empty-state">${esc(e.message)}</p>`;
  }
}

async function selectPlan(id) {
  try {
    const u = await getUser();

    if (!u) {
      location.href = 'login.html';
      return;
    }

    const { data, error } = await db()
      .from('plans')
      .select('id,name,price_inr')
      .eq('id', id)
      .single();

    if (error) throw error;

    const ref = prompt(
      `Plan: ${data.name}\nAmount: ${money(data.price_inr)}\nEnter your payment transaction reference:`
    );

    if (!ref) return;

    const { error: pe } = await db()
      .from('payments')
      .insert({
        user_id: u.id,
        plan_id: data.id,
        amount_inr: data.price_inr,
        reference_code: ref.trim(),
        status: 'pending'
      });

    if (pe) throw pe;

    toast('Payment request sent. Membership starts after admin verification.');

  } catch (e) {
    toast(e.message);
  }
}

async function loadVideo() {
  const id = new URLSearchParams(location.search).get('id');

  if (!id) {
    $('#player-message').textContent = 'Post ID missing in the page URL.';
    return;
  }

  const player = $('#media-player');

  try {
    const { data: v, error } = await db()
      .from('videos')
      .select('id,title,description,thumbnail_url,access_level,categories(name)')
      .eq('id', id)
      .eq('status', 'published')
      .single();

    if (error) throw error;

    $('#video-title').textContent = v.title;
    $('#video-desc').textContent = v.description || '';
    $('#video-category').textContent = v.categories?.name || '';

    if (v.thumbnail_url) {
      $('#video-poster').src = v.thumbnail_url;
    }

    const user = await getUser();

    if (!user) {
      $('#player-message').textContent = 'Please login to watch this post.';
      $('#player-action').href = 'login.html';
      $('#player-action').textContent = 'Login';
      $('#player-action').classList.remove('hidden');
      return;
    }

    const { data: { session } } = await db().auth.getSession();

    if (!session?.access_token) {
      throw Error('Your login session expired. Please log in again.');
    }

    const apiUrl = workerUrl(
      `/api/playback?id=${encodeURIComponent(id)}`
    );

    const r = await fetch(apiUrl, {
      headers: {
        authorization: `Bearer ${session.access_token}`
      }
    });

    const j = await r.json().catch(() => ({
      error: `API returned an invalid response (HTTP ${r.status}).`
    }));

    if (r.status === 402) {
      $('#player-message').textContent =
        'This title requires an active Premium membership.';
      $('#player-action').href = 'plans.html';
      $('#player-action').textContent = 'View plans';
      $('#player-action').classList.remove('hidden');
      return;
    }

    if (!r.ok) {
      throw Error(j.error || `Playback API error ${r.status}.`);
    }

    const stream = j.streamUrl || '';

    if (!stream) {
      throw Error('API returned an empty stream URL. Check videos.playback_url in Supabase.');
    }

    let mediaUrl;

    try {
      mediaUrl = new URL(stream);
    } catch {
      throw Error('The saved playback_url is not a valid URL.');
    }

    if (mediaUrl.protocol !== 'https:') {
      throw Error('Playback URL must use HTTPS.');
    }

    if (/\.mkv(?:$|[?#])/i.test(mediaUrl.pathname + mediaUrl.search)) {
      throw Error('This URL is MKV. Browsers do not reliably play MKV. Use a browser-compatible MP4 or HLS (.m3u8) stream URL.');
    }

    if (j.downloadUrl) {
      const a = $('#download-link');
      a.href = j.downloadUrl;
      a.classList.remove('hidden');
    }

    player.onerror = () => {
      const code = player.error?.code;

      const reason = code === 4
        ? 'Unsupported video format or provider blocked browser playback.'
        : code === 2
          ? 'Network/provider error while loading the stream.'
          : code === 3
            ? 'Video decoding error.'
            : 'The browser could not play this stream.';

      $('#player-message').textContent =
        reason + ' Check the direct URL, provider permissions and CORS.';
    };

    if (/\.m3u8(?:$|[?#])/i.test(mediaUrl.pathname + mediaUrl.search)) {
      if (window.Hls && Hls.isSupported()) {
        const h = new Hls({ enableWorker: true });

        h.on(Hls.Events.ERROR, (_, d) => {
          if (d.fatal) {
            $('#player-message').textContent =
              'HLS playback failed. Check that the .m3u8 playlist and its video segments are publicly reachable and allow CORS.';
          }
        });

        h.loadSource(stream);
        h.attachMedia(player);

      } else if (player.canPlayType('application/vnd.apple.mpegurl')) {
        player.src = stream;

      } else {
        throw Error('This browser cannot play HLS. Try a supported browser or use a direct MP4 URL.');
      }

    } else {
      player.src = stream;
    }

    player.load();
    $('#player-wrap').classList.remove('hidden');
    $('#player-message').textContent = 'Press Play to start.';

  } catch (e) {
    $('#player-message').textContent = e.message;
    $('#player-action').classList.add('hidden');
    console.error('Instahub playback:', e);
  }
}

async function adminBoot() {
  const gate = $('#admin-gate');
  const app = $('#admin-app');

  try {
    await requireAdmin();
    gate.classList.add('hidden');
    app.classList.remove('hidden');

    await Promise.all([
      adminStats(),
      adminVideos(),
      adminCategories(),
      adminPlans(),
      adminAds(),
      adminUsers(),
      adminPayments()
    ]);

  } catch (e) {
    $('#admin-error').textContent = e.message;
  }
}

async function adminStats() {
  const [u, v, p] = await Promise.all([
    db().from('profiles').select('id', { count: 'exact', head: true }),
    db().from('videos').select('id', { count: 'exact', head: true }),
    db().from('payments').select('id', { count: 'exact', head: true })
      .eq('status', 'pending')
  ]);

  $('#stat-users').textContent = u.count ?? '—';
  $('#stat-posts').textContent = v.count ?? '—';
  $('#stat-payments').textContent = p.count ?? '—';
}

async function adminVideos() {
  const { data, error } = await db()
    .from('videos')
    .select('id,title,status,access_level,thumbnail_url,category_id,description,playback_url,download_url,rights_verified,age_consent_verified,created_at,categories(name)')
    .order('created_at', { ascending: false })
    .limit(100);

  if (error) throw error;

  const h = $('#admin-posts');
  if (!h) return;

  h.innerHTML = (data || []).map(v => `
<tr>
  <td>${esc(v.title)}</td>
  <td>${esc(v.categories?.name || '—')}</td>
  <td>${esc(v.access_level)}</td>
  <td>${esc(v.status)}</td>
  <td>
    <button class="btn-sm" data-edit-post="${v.id}">Edit</button>
    <button class="btn-sm danger" data-delete-post="${v.id}">Delete</button>
  </td>
</tr>`).join('') || '<tr><td colspan="5">No posts yet.</td></tr>';

  window._adminVideos = data || [];
}

async function adminCategories() {
  const { data, error } = await db()
    .from('categories')
    .select('*')
    .order('name');

  if (error) throw error;

  const h = $('#admin-categories');

  if (h) {
    h.innerHTML = (data || []).map(c => `
<div class="manage-row">
  <span>${esc(c.name)}</span>
  <span>${c.is_active ? 'Active' : 'Hidden'}</span>
  <button class="btn-sm"
    data-toggle-category="${c.id}"
    data-active="${c.is_active}">
    ${c.is_active ? 'Hide' : 'Show'}
  </button>
</div>`).join('');
  }

  const sel = $('#post-category');

  if (sel) {
    sel.innerHTML =
      '<option value="">No category</option>' +
      (data || []).map(c =>
        `<option value="${c.id}">${esc(c.name)}</option>`
      ).join('');
  }
}

async function adminPlans() {
  const { data, error } = await db()
    .from('plans')
    .select('*')
    .order('price_inr');

  if (error) throw error;

  const h = $('#admin-plans');

  if (h) {
    h.innerHTML = (data || []).map(p => `
<div class="manage-row">
  <span>${esc(p.name)} · ${money(p.price_inr)} / ${p.duration_days}d</span>
  <button class="btn-sm"
    data-toggle-plan="${p.id}"
    data-active="${p.is_active}">
    ${p.is_active ? 'Disable' : 'Enable'}
  </button>
</div>`).join('');
  }
}

const SLOT_NAMES = [
  'home_top',
  'home_after_4',
  'home_after_8',
  'home_after_16',
  'home_bottom',
  'video_before',
  'video_after',
  'plans_top',
  'account_top'
];

async function adminAds() {
  const { data, error } = await db()
    .from('ad_slots')
    .select('*')
    .order('slot_key');

  if (error) throw error;

  const h = $('#admin-ads');

  if (h) {
    h.innerHTML = (data || []).map(a => `
<div class="manage-row">
  <span><b>${esc(a.slot_key)}</b> · ${a.is_enabled ? 'Enabled' : 'Disabled'}</span>
  <button class="btn-sm"
    data-toggle-ad="${esc(a.slot_key)}"
    data-active="${a.is_enabled}">
    ${a.is_enabled ? 'Disable' : 'Enable'}
  </button>
</div>`).join('');
  }
}

async function adminPayments() {
  const h = $('#admin-payment-list');
  if (!h) return;

  const { data, error } = await db()
    .from('payments')
    .select('id,user_id,amount_inr,reference_code,created_at,status,plans(name)')
    .eq('status', 'pending')
    .order('created_at');

  if (error) throw error;

  h.innerHTML = (data || []).map(p => `
<tr>
  <td>${esc(String(p.user_id || 'Member').slice(0, 8))}…</td>
  <td>${esc(p.plans?.name || 'Plan')}</td>
  <td>${money(p.amount_inr)}</td>
  <td>${esc(p.reference_code)}</td>
  <td>
    <button class="btn-sm" data-approve-payment="${p.id}">Approve</button>
    <button class="btn-sm danger" data-reject-payment="${p.id}">Reject</button>
  </td>
</tr>`).join('') || '<tr><td colspan="5">No pending payment requests.</td></tr>';
}

async function adminUsers() {
  const h = $('#admin-users');
  if (!h) return;

  try {
    const { data, error } = await db()
      .from('profiles')
      .select('id,display_name,created_at')
      .order('created_at', { ascending: false })
      .limit(50);

    if (error) throw error;

    h.innerHTML = (data || []).map(u => `
<div class="manage-row">
  <span>
    ${esc(u.display_name || 'Member')}
    <small>${u.id.slice(0, 8)}…</small>
  </span>
  <span>Member</span>
</div>`).join('');

  } catch (e) {
    h.textContent = e.message;
  }
}

async function savePost(e) {
  e.preventDefault();
  const f = e.currentTarget;

  try {
    await requireAdmin();

    const id = f.elements.namedItem('post_id').value || null;

    const payload = {
      title: f.elements.namedItem('title').value.trim(),
      description: f.elements.namedItem('description').value.trim(),
      thumbnail_url: f.elements.namedItem('poster').value.trim() || null,
      category_id: f.elements.namedItem('category').value || null,
      playback_url: f.elements.namedItem('stream').value.trim(),
      download_url: f.elements.namedItem('download').value.trim() || null,
      access_level: f.elements.namedItem('access').value,
      status: f.elements.namedItem('status').value,
      source_type: 'authorized_external',
      rights_verified: f.elements.namedItem('rights').checked,
      age_consent_verified: f.elements.namedItem('consent').checked
    };

    if (!payload.title) throw Error('Title is required.');
    if (!payload.playback_url) throw Error('A stream URL is required.');

    if (!payload.rights_verified || !payload.age_consent_verified) {
      throw Error('Publishing requires verified distribution rights and adult performer age/consent records.');
    }

    const q = id
      ? await db().from('videos').update(payload).eq('id', id).select('id').single()
      : await db().from('videos').insert({
          ...payload,
          created_by: S.user?.id
        }).select('id').single();

    if (q.error) throw q.error;

    f.reset();
    f.elements.namedItem('post_id').value = '';

    toast('Post saved successfully.');
    await adminVideos();

  } catch (err) {
    toast(err.message);
    console.error(err);
  }
}

async function fillEdit(id) {
  const v = (window._adminVideos || []).find(x => x.id === id);
  if (!v) return;

  const f = $('#post-form');

  f.elements.namedItem('post_id').value = v.id;
  f.elements.namedItem('title').value = v.title;
  f.elements.namedItem('description').value = v.description || '';
  f.elements.namedItem('poster').value = v.thumbnail_url || '';
  f.elements.namedItem('category').value = v.category_id || '';
  f.elements.namedItem('access').value = v.access_level;
  f.elements.namedItem('status').value = v.status;
  f.elements.namedItem('stream').value = v.playback_url || '';
  f.elements.namedItem('download').value = v.download_url || '';
  f.elements.namedItem('rights').checked = !!v.rights_verified;
  f.elements.namedItem('consent').checked = !!v.age_consent_verified;

  window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function saveCategory(e) {
  e.preventDefault();
  const f = e.currentTarget;

  try {
    await requireAdmin();

    const name = f.elements.namedItem('name').value.trim();

    const { error } = await db()
      .from('categories')
      .insert({ name, slug: slug(name) });

    if (error) throw error;

    f.reset();
    await adminCategories();
    toast('Category added');

  } catch (e) {
    toast(e.message);
  }
}

async function savePlan(e) {
  e.preventDefault();
  const f = e.currentTarget;

  try {
    await requireAdmin();

    const { error } = await db()
      .from('plans')
      .insert({
        name: f.elements.namedItem('name').value.trim(),
        description: f.elements.namedItem('description').value.trim(),
        price_inr: Number(f.elements.namedItem('price').value),
        duration_days: Number(f.elements.namedItem('days').value),
        is_active: true
      });

    if (error) throw error;

    f.reset();
    await adminPlans();
    toast('Plan saved');

  } catch (e) {
    toast(e.message);
  }
}

async function saveAd(e) {
  e.preventDefault();
  const f = e.currentTarget;

  try {
    await requireAdmin();

    const { error } = await db()
      .from('ad_slots')
      .upsert({
        slot_key: f.elements.namedItem('slot').value.trim(),
        label: f.elements.namedItem('label').value.trim(),
        ad_code: f.elements.namedItem('code').value,
        is_enabled: f.elements.namedItem('enabled').checked
      }, { onConflict: 'slot_key' });

    if (error) throw error;

    f.reset();
    await adminAds();
    toast('Ad placement saved');

  } catch (e) {
    toast(e.message);
  }
}

async function createMember(e) {
  e.preventDefault();
  const f = e.currentTarget;

  try {
    await requireAdmin();

    const r = await workerPost('/api/admin/users', {
      email: f.elements.namedItem('email').value.trim(),
      password: f.elements.namedItem('password').value,
      displayName: f.elements.namedItem('name').value.trim()
    });

    toast(`Member created: ${r.email}`);
    f.reset();
    await adminUsers();

  } catch (e) {
    toast(e.message);
  }
}

async function clicks(e) {
  const b = e.target.closest('button');
  if (!b) return;

  if (b.dataset.category !== undefined) {
    S.category = b.dataset.category === 'all' ? null : b.dataset.category;
    $$('[data-category]').forEach(x =>
      x.classList.toggle('active', x === b)
    );
    await loadPosts(true);
  }

  if (b.id === 'more-posts') await loadPosts();
  if (b.dataset.plan) selectPlan(b.dataset.plan);
  if (b.dataset.logout !== undefined) logout();
  if (b.dataset.editPost) fillEdit(b.dataset.editPost);

  if (b.dataset.deletePost) {
    if (confirm('Delete this post?')) {
      const { error } = await db()
        .from('videos')
        .delete()
        .eq('id', b.dataset.deletePost);

      if (error) toast(error.message);
      else {
        toast('Deleted');
        await adminVideos();
      }
    }
  }

  if (b.dataset.toggleCategory) {
    const { error } = await db()
      .from('categories')
      .update({ is_active: b.dataset.active !== 'true' })
      .eq('id', b.dataset.toggleCategory);

    if (error) toast(error.message);
    else adminCategories();
  }

  if (b.dataset.togglePlan) {
    const { error } = await db()
      .from('plans')
      .update({ is_active: b.dataset.active !== 'true' })
      .eq('id', b.dataset.togglePlan);

    if (error) toast(error.message);
    else adminPlans();
  }

  if (b.dataset.toggleAd) {
    const { error } = await db()
      .from('ad_slots')
      .update({ is_enabled: b.dataset.active !== 'true' })
      .eq('slot_key', b.dataset.toggleAd);

    if (error) toast(error.message);
    else adminAds();
  }

  if (b.dataset.approvePayment) {
    try {
      const { error } = await db().rpc('admin_approve_payment', {
        p_payment_id: b.dataset.approvePayment
      });

      if (error) throw error;

      toast('Payment approved and membership activated.');
      await adminStats();
      await adminPayments();

    } catch (e) {
      toast(e.message);
    }
  }

  if (b.dataset.rejectPayment) {
    try {
      const { error } = await db()
        .from('payments')
        .update({
          status: 'rejected',
          reviewed_at: new Date().toISOString(),
          reviewed_by: S.user?.id
        })
        .eq('id', b.dataset.rejectPayment)
        .eq('status', 'pending');

      if (error) throw error;

      toast('Payment rejected.');
      await adminStats();
      await adminPayments();

    } catch (e) {
      toast(e.message);
    }
  }

  if (b.dataset.tab) {
    $$('[data-admin-panel]').forEach(x =>
      x.classList.toggle('hidden', x.dataset.adminPanel !== b.dataset.tab)
    );

    $$('[data-tab]').forEach(x =>
      x.classList.toggle('active', x === b)
    );
  }
}

async function boot() {
  setBrand();

  document.addEventListener('click', clicks);

  $('#login-form')?.addEventListener('submit', login);
  $('#post-form')?.addEventListener('submit', savePost);
  $('#category-form')?.addEventListener('submit', saveCategory);
  $('#plan-form')?.addEventListener('submit', savePlan);
  $('#ad-form')?.addEventListener('submit', saveAd);
  $('#member-form')?.addEventListener('submit', createMember);
  $('#logout-btn')?.addEventListener('click', logout);

  if ($('#home-page')) {
    await loadCategories();
    await loadPosts(true);
    await loadAds();
  }

  if ($('#account-page')) {
    await account();
    await loadAds();
  }

  if ($('#plans-page')) {
    await loadPlans();
    await loadAds();
  }

  if ($('#video-page')) {
    await loadVideo();
    await loadAds();
  }

  if ($('#admin-page')) {
    await adminBoot();
  }

  if (!$('#admin-page')) {
    await loadAds();
  }
}

document.addEventListener('DOMContentLoaded', () =>
  boot().catch(e => {
    console.error(e);
    toast(e.message);
  })
);

})();
