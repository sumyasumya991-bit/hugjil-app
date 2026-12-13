/* Хөгжил баг — серверийн давхарга (Supabase).
   Апп-ын код нь claude.use("db" | "user" | "assets" | "downloads") гэсэн интерфэйсээр ажилладаг.
   Энэ файл тэр интерфэйсийг Supabase дээр хэрэгжүүлж, нэвтрэх, бүртгүүлэх, админ баталгаажуулалтыг нэмнэ. */
(function () {
  'use strict';
  var CFG = window.HB_CONFIG || {};
  var configured = CFG.url && CFG.key && !/YOUR|ЭНД/i.test(CFG.url + CFG.key);

  function runApp() {
    var t = document.getElementById('appjs');
    if (!t || t.dataset.ran) return;
    t.dataset.ran = '1';
    var s = document.createElement('script');
    s.textContent = t.textContent;
    document.body.appendChild(s);
  }
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  // ---- PWA: service worker + суулгах товч
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(function () {});
  }
  var installEvt = null;
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); installEvt = e; showInstall(); });
  function isStandalone() { return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone; }
  function showInstall() {
    if (isStandalone() || document.getElementById('hbInstall')) return;
    var tb = document.querySelector('.tb');
    if (!tb) { setTimeout(showInstall, 800); return; }
    var b = document.createElement('button');
    b.id = 'hbInstall'; b.className = 'sbtn hb-install'; b.textContent = '📲 Апп суулгах';
    b.onclick = function () {
      if (installEvt) { installEvt.prompt(); installEvt.userChoice.finally(function () { installEvt = null; b.remove(); }); }
      else hbModal('<h2>📲 Утсандаа суулгах</h2><p><b>iPhone (Safari):</b> доод талын «Хуваалцах» ⬆️ товч → «Add to Home Screen» (Нүүр дэлгэцэнд нэмэх).</p><p><b>Android (Chrome):</b> баруун дээд ⋮ цэс → «Install app» эсвэл «Add to Home screen».</p><p><b>Компьютер (Chrome, Edge):</b> хаягийн мөрний баруун талын ⊕ «Суулгах» тэмдэг.</p>');
    };
    tb.insertBefore(b, tb.firstChild.nextSibling);
  }
  var isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  if (isIOS) setTimeout(showInstall, 2500);

  function hbModal(html, keep) {
    var m = document.createElement('div');
    m.className = 'modal on hb-modal';
    m.innerHTML = '<div class="sheet wide">' + html + (keep ? '' : '<div class="row"><button class="btn" data-hbclose>Хаах</button></div>') + '</div>';
    m.addEventListener('click', function (e) { if (e.target === m || e.target.closest('[data-hbclose]')) m.remove(); });
    document.body.appendChild(m);
    return m;
  }
  window.hbModal = hbModal;

  // ---- Тохиргоогүй бол жишээ горимоор ажиллана
  if (!configured) {
    window.HB_STANDALONE_DEMO = true;
    runApp();
    return;
  }

  var sb = window.supabase.createClient(CFG.url, CFG.key, { auth: { persistSession: true, autoRefreshToken: true } });
  window.hbSupabase = sb;
  var session = null, profile = null;

  // ================= Нэвтрэх дэлгэц =================
  var gate = document.createElement('div');
  gate.id = 'hbGate';
  document.body.appendChild(gate);

  function gateShell(inner) {
    gate.hidden = false;
    gate.innerHTML = '<div class="aurora" aria-hidden="true"><i></i><i></i><i></i></div><div class="hb-card pop">' +
      '<div class="hb-logo"><span class="brandMark big"><img src="img/logo-mark.png" alt=""></span><div><b>Хөгжил баг</b><small>Хөгжил ТВ · Enter News · Хөгжил Studio</small></div></div>' + inner + '</div>';
  }
  var mode = 'in';
  function showLogin(msg, isErr) {
    gateShell(
      '<div class="seg hb-seg"><button data-m="in" class="' + (mode === 'in' ? 'on' : '') + '">Нэвтрэх</button><button data-m="up" class="' + (mode === 'up' ? 'on' : '') + '">Бүртгүүлэх</button></div>' +
      '<form id="hbForm" autocomplete="on">' +
      '<label for="hbEmail">И-мэйл</label><input id="hbEmail" type="email" required autocomplete="email" placeholder="ner@gmail.com">' +
      '<label for="hbPass">Нууц үг</label><input id="hbPass" type="password" required minlength="6" autocomplete="' + (mode === 'in' ? 'current-password' : 'new-password') + '" placeholder="Дор хаяж 6 тэмдэгт">' +
      (mode === 'up' ? '<label for="hbPass2">Нууц үг давтах</label><input id="hbPass2" type="password" required minlength="6" autocomplete="new-password">' : '') +
      '<div class="hb-msg' + (isErr ? ' err' : '') + '" id="hbMsg">' + esc(msg || '') + '</div>' +
      '<button class="btn hb-go" id="hbGo">' + (mode === 'in' ? 'Нэвтрэх' : 'Бүртгүүлэх') + '</button>' +
      (mode === 'in' ? '<button type="button" class="hb-link" id="hbForgot">Нууц үгээ мартсан уу?</button>' : '<p class="hint" style="text-align:center">Бүртгүүлсний дараа админ таныг баталгаажуулна.</p>') +
      '</form>');
    gate.querySelector('.hb-seg').onclick = function (e) { var b = e.target.closest('[data-m]'); if (b) { mode = b.dataset.m; showLogin(); } };
    var f = gate.querySelector('#hbForm');
    f.onsubmit = async function (e) {
      e.preventDefault();
      var email = gate.querySelector('#hbEmail').value.trim(), pass = gate.querySelector('#hbPass').value, go = gate.querySelector('#hbGo');
      if (mode === 'up' && pass !== gate.querySelector('#hbPass2').value) { setMsg('Нууц үг таарахгүй байна', true); return; }
      go.disabled = true; go.textContent = 'Түр хүлээнэ үү…';
      try {
        if (mode === 'in') {
          var r = await sb.auth.signInWithPassword({ email: email, password: pass });
          if (r.error) throw r.error;
          session = r.data.session; await afterAuth();
        } else {
          var r2 = await sb.auth.signUp({ email: email, password: pass, options: { emailRedirectTo: location.origin + location.pathname } });
          if (r2.error) throw r2.error;
          if (!r2.data.session) { mode = 'in'; showLogin('📧 ' + email + ' хаяг руу баталгаажуулах холбоос илгээлээ. Имэйлээ шалгаад дараа нь нэвтэрнэ үү.'); return; }
          session = r2.data.session; await afterAuth();
        }
      } catch (err) {
        go.disabled = false; go.textContent = mode === 'in' ? 'Нэвтрэх' : 'Бүртгүүлэх';
        setMsg(trErr(err), true);
      }
    };
    var fg = gate.querySelector('#hbForgot');
    if (fg) fg.onclick = async function () {
      var email = gate.querySelector('#hbEmail').value.trim();
      if (!email) { setMsg('Эхлээд и-мэйлээ бичнэ үү', true); return; }
      var r = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
      setMsg(r.error ? trErr(r.error) : '📧 Нууц үг сэргээх холбоос илгээлээ. Имэйлээ шалгана уу.', !!r.error);
    };
  }
  function setMsg(t, err) { var m = gate.querySelector('#hbMsg'); if (m) { m.textContent = t; m.className = 'hb-msg' + (err ? ' err' : ''); } }
  function trErr(e) {
    var m = (e && e.message) || String(e);
    if (/invalid login/i.test(m)) return 'И-мэйл эсвэл нууц үг буруу байна';
    if (/already registered|already exists/i.test(m)) return 'Энэ и-мэйлээр бүртгэл үүссэн байна. Нэвтэрнэ үү.';
    if (/email not confirmed/i.test(m)) return 'И-мэйлээ баталгаажуулаагүй байна. Имэйлээ шалгана уу.';
    if (/password/i.test(m) && /6/.test(m)) return 'Нууц үг дор хаяж 6 тэмдэгт байх ёстой';
    if (/rate limit|too many/i.test(m)) return 'Хэт олон оролдлого. Түр хүлээгээд дахин оролдоно уу.';
    if (/fetch|network/i.test(m)) return 'Сервертэй холбогдож чадсангүй. Интернэтээ шалгана уу.';
    return m;
  }
  function showPending() {
    gateShell('<div class="hb-pend"><div class="big">⏳</div><h2>Баталгаажуулалт хүлээж байна</h2><p>Таны бүртгэл (' + esc(session.user.email) + ') үүслээ. Админ таныг баталгаажуулсны дараа апп нээгдэнэ.</p>' +
      '<button class="btn" id="hbRe">🔄 Дахин шалгах</button><button class="hb-link" id="hbOut">Гарах</button></div>');
    gate.querySelector('#hbRe').onclick = function () { afterAuth(); };
    gate.querySelector('#hbOut').onclick = function () { sb.auth.signOut().then(function () { location.reload(); }); };
  }
  function showNewPass() {
    gateShell('<form id="hbNP"><h2 style="margin-bottom:8px">🔑 Шинэ нууц үг</h2><label for="hbNp1">Шинэ нууц үг</label><input id="hbNp1" type="password" minlength="6" required autocomplete="new-password"><div class="hb-msg" id="hbMsg"></div><button class="btn hb-go">Хадгалах</button></form>');
    gate.querySelector('#hbNP').onsubmit = async function (e) {
      e.preventDefault();
      var r = await sb.auth.updateUser({ password: gate.querySelector('#hbNp1').value });
      if (r.error) setMsg(trErr(r.error), true); else { setMsg('✅ Нууц үг солигдлоо'); setTimeout(function () { location.href = location.pathname; }, 900); }
    };
  }

  async function loadProfile() {
    var r = await sb.from('profiles').select('*').eq('id', session.user.id).maybeSingle();
    if (r.error) throw r.error;
    profile = r.data;
  }
  var started = false;
  async function afterAuth() {
    try { await loadProfile(); } catch (e) { showLogin(trErr(e), true); return; }
    if (!profile) { showLogin('Профайл олдсонгүй. setup.sql-ийг бүрэн ажиллуулсан эсэхийг шалгана уу.', true); return; }
    if (!profile.approved) { showPending(); return; }
    gate.hidden = true; gate.innerHTML = '';
    if (!started) { started = true; startApp(); }
  }

  sb.auth.onAuthStateChange(function (evt, s) {
    if (evt === 'PASSWORD_RECOVERY') { session = s; showNewPass(); return; }
    if (evt === 'SIGNED_OUT' && started) location.reload();
    if (s) session = s;
  });

  (async function init() {
    gateShell('<div class="hb-pend"><div class="big spin2">⏳</div><p>Ачаалж байна…</p></div>');
    var r = await sb.auth.getSession();
    session = r.data.session;
    if (/type=recovery/.test(location.hash)) return; // onAuthStateChange handles it
    if (session) afterAuth(); else showLogin();
  })();

  // ================= claude.use() интерфэйс =================
  var subs = {}, channel = null;
  function snapOf(map) {
    var docs = Array.from(map.values()).map(function (r) { return { id: r.id, exists: true, data: function () { return r.data; } }; });
    return { docs: docs, size: docs.length, empty: !docs.length, metadata: { fromCache: false } };
  }
  function emit(c, id, data) {
    (subs[c] || []).forEach(function (s) {
      if (s.one && s.one !== id) return;
      if (data == null) s.map.delete(id); else s.map.set(id, { id: id, data: data });
      try { s.cb(s.one ? docSnap(id, s.map.get(id)) : snapOf(s.map)); } catch (e) { console.error(e); }
    });
  }
  function docSnap(id, r) { return { id: id, exists: !!r, data: function () { return r ? r.data : undefined; } }; }
  function ensureChannel() {
    if (channel) return;
    channel = sb.channel('hb-docs').on('postgres_changes', { event: '*', schema: 'public', table: 'docs' }, function (p) {
      if (p.eventType === 'DELETE') { if (p.old && p.old.coll) emit(p.old.coll, p.old.id, null); }
      else if (p.new && p.new.coll) emit(p.new.coll, p.new.id, p.new.data);
    }).subscribe();
  }
  async function loadColl(c, lim) {
    var out = new Map(), from = 0, step = 1000;
    for (;;) {
      var r = await sb.from('docs').select('id,data').eq('coll', c).order('updated_at', { ascending: false }).range(from, from + step - 1);
      if (r.error) throw r.error;
      r.data.forEach(function (x) { out.set(x.id, { id: x.id, data: x.data }); });
      if (r.data.length < step || (lim && out.size >= lim)) break;
      from += step;
    }
    return out;
  }
  function query(c, lim) {
    return {
      orderBy: function () { return query(c, lim); },
      where: function () { return query(c, lim); },
      limit: function (n) { return query(c, n); },
      get: async function () { return snapOf(await loadColl(c, lim)); },
      onSnapshot: function (cb, err) {
        var s = { cb: cb, map: new Map() };
        (subs[c] = subs[c] || new Set()).add(s);
        ensureChannel();
        loadColl(c, lim).then(function (m) { m.forEach(function (v, k) { if (!s.map.has(k)) s.map.set(k, v); }); cb(snapOf(s.map)); })
          .catch(function (e) { console.error(e); if (err) err(e); });
        return function () { subs[c].delete(s); };
      }
    };
  }
  // Утас унтаад сэрэхэд (эсвэл интернэт тасраад залгагдахад) өгөгдлийг дахин татна — чат, ажил хоцрохгүй
  var hiddenAt = 0;
  function resync() {
    Object.keys(subs).forEach(function (c) {
      var list = Array.from(subs[c] || []).filter(function (s) { return !s.one; });
      if (!list.length) return;
      loadColl(c).then(function (m) {
        list.forEach(function (s) { s.map = new Map(m); try { s.cb(snapOf(s.map)); } catch (e) { console.error(e); } });
      }).catch(function () {});
    });
    if (channel && channel.state !== 'joined') { try { sb.removeChannel(channel); } catch (e) {} channel = null; ensureChannel(); }
  }
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    if (hiddenAt && Date.now() - hiddenAt > 30000) resync();
  });
  window.addEventListener('online', function () { if (started) resync(); });

  function split(path) { var i = path.lastIndexOf('/'); return [path.slice(0, i), path.slice(i + 1)]; }
  var DB = {
    collection: function (c) { return query(c); },
    doc: function (path) {
      var p = split(path), c = p[0], id = p[1];
      var api = {
        get: async function () {
          var r = await sb.from('docs').select('data').eq('coll', c).eq('id', id).maybeSingle();
          if (r.error) throw r.error;
          return docSnap(id, r.data ? { id: id, data: r.data.data } : null);
        },
        set: async function (data) {
          var clean = JSON.parse(JSON.stringify(data));
          var r = await sb.from('docs').upsert({ coll: c, id: id, data: clean, updated_at: new Date().toISOString() }).select('data').maybeSingle();
          if (r.error) throw new Error(trDb(r.error));
          emit(c, id, (r.data && r.data.data) || clean); // сервер засварласан утга (жишээ нь ирцийн цаг)
        },
        update: async function (patch) { var cur = await api.get(); return api.set(Object.assign({}, cur.data() || {}, patch)); },
        delete: async function () {
          var r = await sb.from('docs').delete().eq('coll', c).eq('id', id);
          if (r.error) throw new Error(trDb(r.error));
          emit(c, id, null);
        },
        onSnapshot: function (cb, err) {
          var s = { cb: cb, map: new Map(), one: id };
          (subs[c] = subs[c] || new Set()).add(s);
          ensureChannel();
          api.get().then(function (x) { if (x.exists) s.map.set(id, { id: id, data: x.data() }); cb(docSnap(id, s.map.get(id))); }).catch(function (e) { if (err) err(e); });
          return function () { subs[c].delete(s); };
        }
      };
      return api;
    }
  };
  function trDb(e) { var m = (e && e.message) || String(e); return /row-level security|permission/i.test(m) ? 'Танд энэ үйлдлийг хийх эрх алга' : m; }

  var USER = {
    id: async function () { return session.user.id; },
    me: async function () { return { id: session.user.id, name: '' }; },
    isOwner: async function () { return !!(profile && profile.is_admin); },
    canEdit: async function () { return !!(profile && profile.is_admin); },
    can: async function () { return true; },
    profiles: async function () { return {}; },
    search: async function () { return []; }
  };
  var MAXB = (window.HB_MAX_MB || 50) * 1024 * 1024;
  var ASSETS = {
    upload: async function (file) {
      if (file.size > MAXB) { var e = new Error('Файл ' + (window.HB_MAX_MB || 50) + ' МБ-аас том байна'); e.code = 'too_large'; throw e; }
      var ext = (file.name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'bin';
      var path = session.user.id + '/' + Date.now() + '-' + Math.random().toString(36).slice(2, 10) + '.' + ext;
      var r = await sb.storage.from('files').upload(path, file, { contentType: file.type || 'application/octet-stream', upsert: false });
      if (r.error) throw new Error(trDb(r.error));
      var url = sb.storage.from('files').getPublicUrl(path).data.publicUrl;
      return { id: path, url: url, sizeBytes: file.size, contentType: file.type };
    },
    delete: async function (id) { var r = await sb.storage.from('files').remove([id]); if (r.error) throw r.error; },
    list: async function () { return { assets: [], usage: {} }; }
  };
  var DL = {
    save: async function (o) {
      var blob = o.data instanceof Blob ? o.data : new Blob([o.data]);
      var u = URL.createObjectURL(blob), a = document.createElement('a');
      a.href = u; a.download = o.filename || 'file'; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(u); }, 4000);
      return { status: 'saved' };
    }
  };

  function startApp() {
    window.claude = {
      use: async function (name) {
        if (name === 'db') return DB;
        if (name === 'user') return USER;
        if (name === 'assets') return ASSETS;
        if (name === 'downloads') return DL;
        return null;
      }
    };
    runApp();
    setTimeout(addChrome, 1200);
  }

  // ---- Гарах товч + админы хэрэглэгчийн удирдлага
  function addChrome() {
    var tb = document.querySelector('.tb');
    if (!tb) { setTimeout(addChrome, 800); return; }
    if (!document.getElementById('hbOutBtn')) {
      var o = document.createElement('button');
      o.id = 'hbOutBtn'; o.className = 'sbtn'; o.textContent = '⎋ Гарах'; o.title = session.user.email;
      o.onclick = function () { if (o.dataset.s !== '1') { o.dataset.s = '1'; o.textContent = 'Дахин дарж гарах'; setTimeout(function () { o.dataset.s = ''; o.textContent = '⎋ Гарах'; }, 3000); return; } sb.auth.signOut().then(function () { location.reload(); }); };
      tb.appendChild(o);
    }
    if (profile && profile.is_admin) { adminBtn(); setInterval(adminBtn, 60000); }
    showInstall();
    pushBtn();
  }
  async function adminBtn() {
    var r = await sb.from('profiles').select('id,email,approved,is_admin,created_at').order('created_at', { ascending: true });
    if (r.error) return;
    var pend = r.data.filter(function (p) { return !p.approved; }).length;
    var b = document.getElementById('hbUsers');
    if (!b) { b = document.createElement('button'); b.id = 'hbUsers'; b.className = 'sbtn hb-users'; b.onclick = function () { usersModal(); }; var tb = document.querySelector('.tb'); tb.insertBefore(b, document.getElementById('bell')); }
    b.innerHTML = '👤 Хэрэглэгчид' + (pend ? ' <em>' + pend + '</em>' : '');
    b.classList.toggle('alert', !!pend);
  }
  async function usersModal() {
    var r = await sb.from('profiles').select('id,email,approved,is_admin,created_at').order('created_at', { ascending: false });
    if (r.error) { alertMsg(r.error.message); return; }
    var rows = r.data.map(function (p) {
      var me = p.id === session.user.id;
      return '<div class="item" style="cursor:default"><div class="grow"><b>' + esc(p.email) + (me ? ' (та)' : '') + '</b><small>' + new Date(p.created_at).toLocaleDateString() + ' · ' + (p.approved ? (p.is_admin ? '👑 Админ' : '✅ Ажилтан') : '⏳ Хүлээгдэж буй') + '</small></div>' +
        (me ? '' : (p.approved ? '<button class="sbtn" data-u="' + p.id + '" data-a="block">Хандалт хаах</button>' + (p.is_admin ? '<button class="sbtn" data-u="' + p.id + '" data-a="unadmin">Админаас хасах</button>' : '<button class="sbtn" data-u="' + p.id + '" data-a="admin">Админ болгох</button>')
          : '<button class="sbtn ok" data-u="' + p.id + '" data-a="ok">✅ Баталгаажуулах</button>')) + '</div>';
    }).join('');
    var m = hbModal('<h2>👤 Хэрэглэгчид</h2><p class="hint">Шинээр бүртгүүлсэн хүнийг баталгаажуулсны дараа апп нээгдэнэ. Ажлаас гарсан хүний хандалтыг хаана.</p><div class="list" style="margin-top:10px">' + rows + '</div>');
    m.addEventListener('click', async function (e) {
      var b = e.target.closest('[data-u]'); if (!b) return;
      var p = r.data.find(function (x) { return x.id === b.dataset.u; }), a = b.dataset.a;
      var approve = a === 'block' ? false : true, admin = a === 'admin' ? true : a === 'unadmin' ? false : (a === 'block' ? false : p.is_admin);
      var res = await sb.rpc('set_member', { target: p.id, approve: approve, admin: admin });
      if (res.error) { alertMsg(res.error.message); return; }
      m.remove(); usersModal(); adminBtn();
    });
  }
  // ================= Push мэдэгдэл =================
  function b64u(s) { s = s.replace(/-/g, '+').replace(/_/g, '/'); var r = atob(s + '==='.slice((s.length + 3) % 4)), a = new Uint8Array(r.length); for (var i = 0; i < r.length; i++) a[i] = r.charCodeAt(i); return a; }
  var vapidKey = null;
  async function getVapid() {
    if (vapidKey) return vapidKey;
    try { var r = await fetch(CFG.url + '/functions/v1/push', { headers: { apikey: CFG.key } }); if (r.ok) vapidKey = (await r.json()).publicKey || null; } catch (e) {}
    return vapidKey; // push функц тохируулаагүй бол null → товч гарахгүй
  }
  function pushOK() { return vapidKey && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; }
  async function saveSub(s) {
    var j = s.toJSON();
    var r = await sb.from('push_subs').upsert({ endpoint: j.endpoint, uid: session.user.id, sub: j, ua: navigator.userAgent.slice(0, 200) });
    if (r.error) throw r.error;
  }
  async function pushBtn() {
    var tb = document.querySelector('.tb'), b = document.getElementById('hbPush');
    if (!tb) return;
    await getVapid();
    if (!pushOK()) {
      // iPhone: мэдэгдэл зөвхөн нүүр дэлгэцэнд суулгасан апп дээр ажиллана
      if (isIOS && !isStandalone() && vapidKey && !b) {
        b = document.createElement('button'); b.id = 'hbPush'; b.className = 'sbtn hb-push'; b.textContent = '🔔 Мэдэгдэл';
        b.onclick = function () { hbModal('<h2>🔔 iPhone дээр мэдэгдэл авах</h2><p>iPhone дээр мэдэгдэл зөвхөн <b>нүүр дэлгэцэнд суулгасан</b> апп дээр ажиллана (iOS 16.4+).</p><p>Safari → «Хуваалцах» ⬆️ → <b>Add to Home Screen</b> → нүүр дэлгэцээс апп-аа нээгээд 🔔 товчийг дахин дарна уу.</p>'); };
        tb.insertBefore(b, document.getElementById('bell'));
      }
      return;
    }
    var reg = await navigator.serviceWorker.ready, cur = await reg.pushManager.getSubscription();
    if (cur && Notification.permission === 'granted') { saveSub(cur).catch(function () {}); if (b) b.remove(); return; }
    if (Notification.permission === 'denied') { if (b) b.remove(); return; }
    if (!b) {
      b = document.createElement('button'); b.id = 'hbPush'; b.className = 'sbtn hb-push'; b.textContent = '🔔 Мэдэгдэл асаах';
      b.title = 'Шинэ чат, ажил, зарлал ирэхэд утсанд мэдэгдэл ирнэ';
      tb.insertBefore(b, document.getElementById('bell'));
    }
    b.onclick = async function () {
      b.disabled = true;
      try {
        var perm = await Notification.requestPermission();
        if (perm !== 'granted') { alertMsg('Мэдэгдлийг зөвшөөрөөгүй тул асаасангүй'); b.disabled = false; return; }
        var s = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(vapidKey) });
        await saveSub(s);
        alertMsg('🔔 Мэдэгдэл асаалаа! Шинэ чат, ажил, зарлал ирэхэд мэдэгдэнэ.');
        b.remove();
      } catch (e) { b.disabled = false; alertMsg('Мэдэгдэл асааж чадсангүй: ' + ((e && e.message) || e)); }
    };
  }

  function alertMsg(t) { var e = document.getElementById('toast'); if (e) { e.textContent = t; e.classList.add('on'); setTimeout(function () { e.classList.remove('on'); }, 3000); } }
})();
