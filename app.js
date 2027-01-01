/* Thẻ Yu-Gi-Oh — PWA (standalone)
   - Lưu cục bộ (localStorage) + đồng bộ tùy chọn qua Supabase.
   - Tra cứu: theo tên (Anh/Nhật) hoặc mã bộ (TCG & Nhật -JP).
   - Quét thẻ: chụp/chọn ảnh -> OCR trên máy (Tesseract, eng+jpn) -> tra cứu.
   Nguồn dữ liệu:
     YGOPRODeck  : set/rarity/giá/ảnh (bản TCG).
     ygoresources: index tên tiếng Nhật -> tên tiếng Anh (OCG).
     Yugipedia   : mã bộ Nhật (-JP) -> tên thẻ (qua trang redirect). */
(function () {
  "use strict";
  var API = "https://db.ygoprodeck.com/api/v7/cardinfo.php";
  var SETINFO = "https://db.ygoprodeck.com/api/v7/cardsetsinfo.php";
  var IMG = "https://images.ygoprodeck.com/images/cards_small/";
  var IMG_FULL = "https://images.ygoprodeck.com/images/cards/";
  var TCGP_IMG = "https://product-images.tcgplayer.com/fit-in/437x437/";
  var TCGP_THUMB = "https://tcgplayer-cdn.tcgplayer.com/product/";
  var YGORES = "https://db.ygoresources.com/data";
  var JA_IDX = YGORES + "/idx/card/name/ja";
  var YUGI = "https://yugipedia.com/api.php";
  var TCGREP_SEARCH = "https://tcgrepublic.com/product/text_search.html";
  var TCGREP_PROXY = "https://script.google.com/macros/s/AKfycbyiYykyuf8lXo4cWdzwtsX0TXMRA24NX0swfT5fF4ZEAn6WEsAzcxzUTtjvXTZDygC2/exec?url=";
  var TESS_CDN = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";
  var SB_CDN = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.74.0/dist/umd/supabase.min.js";

  var LS_LOCAL = "ygo_collection_v2", LS_V1 = "ygo_collection_v1", LS_PENDING = "ygo_pending_v1", LS_THEME = "ygo_theme";
  var CFG = window.YGO_CONFIG || {};
  function sbConf() { var u = "", k = ""; try { u = localStorage.getItem("ygo_sb_url") || ""; k = localStorage.getItem("ygo_sb_key") || ""; } catch (e) {} return { url: u || CFG.supabaseUrl || "", key: k || CFG.supabaseAnonKey || "" }; }
  function cloudConfigured() { var c = sbConf(); return !!(c.url && c.key); }

  // --- TCGPlayer static price data (from tcgcsv.com, hosted on same origin) ---
  var _tcgPriceCache = {};
  function fetchTcgPrices(setCode) {
    // setCode e.g. "RA01-EN029" → abbr "RA01"
    var parts = setCode.toUpperCase().split("-");
    var abbr = parts[0];
    if (_tcgPriceCache[abbr]) return Promise.resolve(_tcgPriceCache[abbr]);
    if (_tcgPriceCache[abbr] === null) return Promise.resolve(null);
    return fetch("./prices/" + abbr.replace("/", "-") + ".json")
      .then(function (r) { if (!r.ok) throw 0; return r.json(); })
      .then(function (data) { _tcgPriceCache[abbr] = data; return data; })
      .catch(function () { _tcgPriceCache[abbr] = null; return null; });
  }
  function getTcgPriceForCode(priceData, setCode) {
    if (!priceData) return null;
    var up = setCode.toUpperCase();
    return priceData[up] || null; // array of {r, m, l, id}
  }

  var CONDS = [
    { c: "NM", name: "Near Mint", f: 1.00 }, { c: "LP", name: "Lightly Pl.", f: 0.85 },
    { c: "MP", name: "Moderate", f: 0.70 }, { c: "HP", name: "Heavy Pl.", f: 0.55 }, { c: "DMG", name: "Damaged", f: 0.40 }
  ];
  var LANGS = [
    { c: "EN", name: "Tiếng Anh (EN)" }, { c: "JP", name: "Tiếng Nhật – OCG (JP)" }, { c: "AE", name: "Asian-English (AE)" },
    { c: "KR", name: "Tiếng Hàn (KR)" }, { c: "DE", name: "Tiếng Đức (DE)" }, { c: "FR", name: "Tiếng Pháp (FR)" },
    { c: "IT", name: "Tiếng Ý (IT)" }, { c: "PT", name: "Bồ Đào Nha (PT)" }, { c: "SP", name: "Tây Ban Nha (SP)" }
  ];
  function condFactor(c) { for (var i = 0; i < CONDS.length; i++) if (CONDS[i].c === c) return CONDS[i].f; return 1; }
  // vùng mã TCG mà YGOPRODeck có dữ liệu (region trong XXX-<REGION>###)
  var TCG_REGIONS = { EN: 1, FR: 1, DE: 1, IT: 1, PT: 1, SP: 1, "": 1 };

  function $(id) { return document.getElementById(id); }
  function el(t, c, x) { var e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; }
  function money(n) { n = Number(n) || 0; return "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function escapeHtml(s) { return String(s).replace(/[&<>"']/g, function (c) { return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]; }); }
  function slug(s) { return String(s == null ? "" : s).replace(/[^A-Za-z0-9]+/g, ".").replace(/^\.+|\.+$/g, "") || "x"; }
  function makeKey(it) { return it.cardId + "~" + slug(it.setCode || "nocode") + "~" + slug(it.rarity || "na") + "~" + (it.condition || "NM") + "~" + (it.lang || "EN"); }
  function hasJapanese(s) { return /[぀-ヿ㐀-䶿一-鿿ｦ-ﾟ]/.test(s || ""); }
  var toastTimer;
  function toast(m) { var t = $("toast"); t.textContent = m; t.classList.add("show"); clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.classList.remove("show"); }, 1900); }
  function loadScript(src) { return new Promise(function (res, rej) { var s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = function () { rej(new Error("load " + src)); }; document.head.appendChild(s); }); }

  function rarityClass(r) {
    r = (r || "").toLowerCase();
    if (r.indexOf("secret") >= 0) return "r-secret";
    if (r.indexOf("ghost") >= 0) return "r-ghost";
    if (r.indexOf("ultra") >= 0) return "r-ultra";
    if (r.indexOf("super") >= 0) return "r-super";
    if (r.indexOf("rare") >= 0 && r.indexOf("common") < 0) return "r-rare";
    if (r.indexOf("common") >= 0) return "";
    return "r-special";
  }
  function rarChip(r) { return el("span", "rar " + rarityClass(r), r || "—"); }
  function condChip(c) { return el("span", "tag c-" + (c || "nm").toLowerCase(), c || "NM"); }
  function langChip(l) { return el("span", "tag lang", l || "EN"); }
  var RARITY_RANK = {};
  ["Common", "Short Print", "Rare", "Super Rare", "Ultra Rare", "Ultimate Rare", "Secret Rare", "Prismatic Secret Rare", "Ultra Secret Rare", "Platinum Secret Rare", "Ghost Rare", "Starlight Rare", "Collector's Rare", "Platinum Rare", "Gold Rare", "Quarter Century Secret Rare"].forEach(function (r, i) { RARITY_RANK[r] = i; });
  function byRarityRank(a, b) { var ra = RARITY_RANK[a.set_rarity], rb = RARITY_RANK[b.set_rarity]; if (ra == null) ra = 90; if (rb == null) rb = 90; return ra - rb || (a.set_rarity || "").localeCompare(b.set_rarity || ""); }
  function withMono(code) { return el("span", "mono", code || "—"); }
  function hintCenter(m) { return el("p", "hint center", m); }
  function hintRetry(msg, retryFn) {
    var wrap = el("div", "hint center");
    wrap.appendChild(document.createTextNode(msg + " "));
    var btn = el("button", "btn sm", "🔄 Thử lại");
    btn.addEventListener("click", retryFn);
    wrap.appendChild(document.createElement("br"));
    wrap.appendChild(btn);
    return wrap;
  }

  // ============ HỌC HỎI THEO CÁCH DÙNG (lưu cục bộ) ============
  var Learn = (function () {
    function get(k, def) { try { var r = localStorage.getItem(k); return r ? JSON.parse(r) : def; } catch (e) { return def; } }
    function set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
    function nrm(s) { return (s || "").toLowerCase().replace(/\s+/g, "").replace(/[^a-z0-9぀-ヿ㐀-䶿一-鿿]/g, ""); }
    return {
      bump: function (kind, val) { if (!val) return; var m = get("ygo_use_" + kind, {}); m[val] = (m[val] || 0) + 1; set("ygo_use_" + kind, m); },
      top: function (kind, fb) { var m = get("ygo_use_" + kind, {}), best = fb, bc = 0; for (var k in m) { if (m[k] > bc) { bc = m[k]; best = k; } } return best; },
      ocrFixGet: function (raw) { var m = get("ygo_ocr_fix", {}); return m[nrm(raw)]; },
      ocrFixSet: function (raw, fixed) { if (!raw || !fixed || nrm(raw) === nrm(fixed)) return; var m = get("ygo_ocr_fix", {}); m[nrm(raw)] = fixed; set("ygo_ocr_fix", m); },
      logPrice: function (id, price) { if (!id || !(price > 0)) return; var key = "ygo_ph_" + id, a = get(key, []); var d = new Date().toISOString().slice(0, 10); if (a.length && a[a.length - 1].d === d) a[a.length - 1].p = price; else a.push({ d: d, p: price }); if (a.length > 60) a = a.slice(-60); set(key, a); },
      priceHistory: function (id) { return get("ygo_ph_" + id, []); }
    };
  })();
  function sparkline(pts) {
    var w = 240, h = 44, pad = 4, ns = "http://www.w3.org/2000/svg";
    var vals = pts.map(function (p) { return p.p; }); var min = Math.min.apply(null, vals), max = Math.max.apply(null, vals); var rng = Math.max(1e-6, max - min);
    var step = (w - 2 * pad) / Math.max(1, pts.length - 1);
    var d = pts.map(function (p, i) { return (i ? "L" : "M") + (pad + i * step).toFixed(1) + "," + (pad + (h - 2 * pad) * (1 - (p.p - min) / rng)).toFixed(1); }).join(" ");
    var svg = document.createElementNS(ns, "svg"); svg.setAttribute("viewBox", "0 0 " + w + " " + h); svg.setAttribute("width", "100%"); svg.setAttribute("class", "sparkline");
    var path = document.createElementNS(ns, "path"); path.setAttribute("d", d); path.setAttribute("fill", "none"); path.setAttribute("stroke", "var(--gold)"); path.setAttribute("stroke-width", "2"); path.setAttribute("stroke-linejoin", "round"); svg.appendChild(path);
    var last = pts[pts.length - 1]; var cx = pad + (pts.length - 1) * step, cy = pad + (h - 2 * pad) * (1 - (last.p - min) / rng);
    var dot = document.createElementNS(ns, "circle"); dot.setAttribute("cx", cx.toFixed(1)); dot.setAttribute("cy", cy.toFixed(1)); dot.setAttribute("r", "3"); dot.setAttribute("fill", "var(--gold)"); svg.appendChild(dot);
    return svg;
  }

  function normalize(raw) {
    var it = {
      cardId: Number(raw.cardId || raw.card_id) || 0, name: String(raw.name || ""),
      setCode: String(raw.setCode || raw.set_code || ""), setName: String(raw.setName || raw.set_name || ""),
      rarity: String(raw.rarity || ""), price: Number(raw.price) || 0,
      condition: raw.condition || "NM", lang: raw.lang || "EN", qty: Math.max(1, Number(raw.qty) || 1)
    };
    it.key = makeKey(it); return it;
  }

  // ============ STORE ============ (giữ nguyên: local + Supabase tùy chọn)
  var Store = (function () {
    var items = new Map(), listeners = [];
    var mode = "local", loaded = false, sb = null, user = null, rt = null;
    function notify() { for (var i = 0; i < listeners.length; i++) try { listeners[i](); } catch (e) {} }
    function readLocalArray() {
      var out = [];
      [LS_LOCAL, LS_V1].forEach(function (k) { try { var a = JSON.parse(localStorage.getItem(k) || "[]"); if (Array.isArray(a)) a.forEach(function (x) { out.push(normalize(x)); }); } catch (e) {} });
      var m = new Map(); out.forEach(function (it) { var e = m.get(it.key); if (e) e.qty += it.qty; else m.set(it.key, it); });
      return Array.from(m.values());
    }
    function persistLocal() { try { localStorage.setItem(LS_LOCAL, JSON.stringify(Array.from(items.values()))); } catch (e) {} }
    function readPending() { try { return JSON.parse(localStorage.getItem(LS_PENDING) || "[]"); } catch (e) { return []; } }
    function writePending(a) { try { localStorage.setItem(LS_PENDING, JSON.stringify(a)); } catch (e) {} }
    function enqueue(op) { var p = readPending(); p.push(op); writePending(p); }
    function okThrow(r) { if (r && r.error) throw r.error; return r; }
    function toRow(it) { return { user_id: user.id, key: it.key, card_id: it.cardId, name: it.name, set_code: it.setCode, set_name: it.setName, rarity: it.rarity, price: it.price, condition: it.condition, lang: it.lang, qty: it.qty, updated_at: new Date().toISOString() }; }
    function fromRow(r) { return normalize({ cardId: r.card_id, name: r.name, setCode: r.set_code, setName: r.set_name, rarity: r.rarity, price: r.price, condition: r.condition, lang: r.lang, qty: r.qty }); }
    function flushPending() {
      if (mode !== "cloud" || !sb || !user) return Promise.resolve();
      var p = readPending(); if (!p.length) return Promise.resolve(); writePending([]);
      var chain = Promise.resolve();
      p.forEach(function (op) { chain = chain.then(function () { if (op.t === "upsert") return sb.from("cards").upsert(toRow(op.it)).then(okThrow); if (op.t === "delete") return sb.from("cards").delete().eq("user_id", user.id).eq("key", op.key).then(okThrow); }).catch(function () { enqueue(op); }); });
      return chain;
    }
    function setItemsFromLocal() { items = new Map(); readLocalArray().forEach(function (it) { items.set(it.key, it); }); persistLocal(); }
    function initLocal() { mode = "local"; setItemsFromLocal(); loaded = true; notify(); }
    function cloudPull() {
      return sb.from("cards").select("*").eq("user_id", user.id).then(function (r) {
        if (r.error) throw r.error;
        var m = new Map(); (r.data || []).forEach(function (row) { var it = fromRow(row); m.set(it.key, it); });
        var extras = []; readLocalArray().forEach(function (it) { if (!m.has(it.key)) { m.set(it.key, it); extras.push(it); } });
        items = m; loaded = true; notify();
        if (extras.length) sb.from("cards").upsert(extras.map(toRow)).then(function (rr) { if (!rr.error) toast("Đã đưa " + extras.length + " lá lên tài khoản"); });
      });
    }
    function subscribeRealtime() {
      try { if (rt) sb.removeChannel(rt);
        rt = sb.channel("cards-" + user.id).on("postgres_changes", { event: "*", schema: "public", table: "cards", filter: "user_id=eq." + user.id }, function (p) {
          if (p.eventType === "DELETE") { if (p.old && p.old.key) items.delete(p.old.key); } else { var it = fromRow(p.new); items.set(it.key, it); } notify();
        }).subscribe();
      } catch (e) {}
    }
    function enterCloud(u) { mode = "cloud"; user = u; loaded = false; notify(); flushPending().then(cloudPull).then(subscribeRealtime).catch(function () { setItemsFromLocal(); loaded = true; notify(); toast("Chưa kết nối được máy chủ, dùng dữ liệu máy"); }); }
    function leaveCloud() { if (rt && sb) try { sb.removeChannel(rt); } catch (e) {} rt = null; user = null; initLocal(); }
    function writeItem(it) { items.set(it.key, it); persistLocal(); notify(); if (mode === "cloud" && sb && user) return sb.from("cards").upsert(toRow(it)).then(okThrow).catch(function () { enqueue({ t: "upsert", it: it }); }); return Promise.resolve(); }
    function deleteKey(key) { items.delete(key); persistLocal(); notify(); if (mode === "cloud" && sb && user) return sb.from("cards").delete().eq("user_id", user.id).eq("key", key).then(okThrow).catch(function () { enqueue({ t: "delete", key: key }); }); return Promise.resolve(); }
    window.addEventListener("online", function () { if (mode === "cloud") flushPending(); });
    return {
      get mode() { return mode; }, get loaded() { return loaded; }, get user() { return user; }, get cloudReady() { return !!sb; },
      list: function () { return Array.from(items.values()); }, get: function (k) { return items.get(k); }, onChange: function (cb) { listeners.push(cb); },
      init: function () {
        initLocal(); var cf = sbConf(); if (!cf.url || !cf.key) return;
        loadScript(SB_CDN).then(function () {
          sb = window.supabase.createClient(cf.url, cf.key);
          sb.auth.getSession().then(function (r) { var u = r && r.data && r.data.session && r.data.session.user; if (u) enterCloud(u); notify(); });
          sb.auth.onAuthStateChange(function (_e, s) { var u = s && s.user; if (u && (!user || user.id !== u.id)) enterCloud(u); else if (!u && user) leaveCloud(); notify(); });
        }).catch(function () { toast("Không tải được thư viện đồng bộ"); });
      },
      // Đăng nhập bằng email + mật khẩu; chưa có tài khoản thì tự tạo. Không cần link mail.
      signInPassword: function (email, pw) {
        if (!sb) return Promise.reject(new Error("no sb"));
        return sb.auth.signInWithPassword({ email: email, password: pw }).then(function (r) {
          if (!r.error) return { ok: true };
          if (/not confirmed|confirm/i.test(r.error.message || "")) throw { msg: "Email này chưa xác nhận. Vào Supabase tắt “Confirm email”, xóa user này ở Authentication → Users, rồi tạo lại." };
          return sb.auth.signUp({ email: email, password: pw }).then(function (s) {
            if (s.error) { if (/already registered|already exists/i.test(s.error.message)) throw { msg: "Email này đã có tài khoản nhưng mật khẩu không khớp. Nhập đúng mật khẩu, hoặc xóa user ở Supabase → Authentication → Users rồi tạo lại." }; throw { msg: s.error.message }; }
            if (s.data && s.data.session) return { ok: true };            // xác nhận email đã tắt -> vào luôn
            throw { msg: "Tài khoản mới cần tắt xác nhận email: Supabase → Authentication → Sign In / Providers → Email, tắt “Confirm email”, rồi bấm lại.", needConfirm: true };
          });
        });
      },
      signOut: function () { if (sb) sb.auth.signOut(); },
      add: function (item, addQty) {
        addQty = Math.max(1, addQty || 1); var key = makeKey(item); var cur = items.get(key);
        var it = cur ? { cardId: cur.cardId, name: cur.name, setCode: cur.setCode, setName: cur.setName, rarity: cur.rarity, price: cur.price, condition: cur.condition, lang: cur.lang, qty: cur.qty + addQty, key: key, thumb: item.thumb || cur.thumb || "", addedAt: cur.addedAt || Date.now() }
          : { cardId: item.cardId, name: item.name, setCode: item.setCode, setName: item.setName, rarity: item.rarity, price: item.price, condition: item.condition, lang: item.lang, qty: addQty, key: key, thumb: item.thumb || "", addedAt: Date.now() };
        return writeItem(it);
      },
      setQty: function (key, qty) { var cur = items.get(key); if (!cur) return Promise.resolve(); if (qty <= 0) return deleteKey(key); return writeItem({ cardId: cur.cardId, name: cur.name, setCode: cur.setCode, setName: cur.setName, rarity: cur.rarity, price: cur.price, condition: cur.condition, lang: cur.lang, qty: qty, key: key, thumb: cur.thumb || "" }); },
      remove: function (key) { return deleteKey(key); },
      updateThumb: function (key, thumb) {
        var cur = items.get(key); if (!cur || cur.thumb) return Promise.resolve();
        cur.thumb = thumb; persistLocal();
        // lưu cloud ngầm, KHÔNG gọi notify() để tránh render lại cả danh sách
        if (mode === "cloud" && sb && user) sb.from("cards").upsert(toRow(cur)).catch(function () { enqueue({ t: "upsert", it: cur }); });
        return Promise.resolve();
      },
      edit: function (oldKey, cond, lang, qty) {
        var cur = items.get(oldKey); if (!cur) return Promise.resolve();
        var target = { cardId: cur.cardId, name: cur.name, setCode: cur.setCode, setName: cur.setName, rarity: cur.rarity, price: cur.price, condition: cond, lang: lang, qty: qty, thumb: cur.thumb || "" };
        var newKey = makeKey(target);
        if (newKey !== oldKey) { var ex = items.get(newKey); target.qty = qty + (ex ? ex.qty : 0); target.key = newKey; return Promise.all([deleteKey(oldKey), writeItem(target)]); }
        target.key = newKey; return writeItem(target);
      }
    };
  })();

  // ============ TABS / THEME ============
  var tabs = [{ btn: "t-search", panel: "p-search" }, { btn: "t-collection", panel: "p-collection" }];
  // Quét thẻ tạm ẩn — bật lại: thêm { btn: "t-scan", panel: "p-scan" } và bỏ hidden trong HTML
  function showTab(id) { tabs.forEach(function (t) { var s = t.panel === id; $(t.btn).setAttribute("aria-selected", s ? "true" : "false"); $(t.panel).hidden = !s; }); try { localStorage.setItem("ygo_tab", id); } catch (e) {} if (id === "p-collection") renderCollection(); }
  function saveLast(m, qq) { try { localStorage.setItem("ygo_lastq", JSON.stringify({ mode: m, q: qq })); } catch (e) {} }

  // ============ LỊCH SỬ TÌM KIẾM ============
  var HIST_KEY = "ygo_search_history", HIST_MAX = 12;
  function getHistory() { try { return JSON.parse(localStorage.getItem(HIST_KEY)) || []; } catch (e) { return []; } }
  function addHistory(m, q, name) {
    if (!q) return;
    var h = getHistory().filter(function (x) { return x.q !== q; });
    h.unshift({ mode: m, q: q, name: name || q, t: Date.now() });
    if (h.length > HIST_MAX) h = h.slice(0, HIST_MAX);
    try { localStorage.setItem(HIST_KEY, JSON.stringify(h)); } catch (e) {}
  }
  function clearHistory() { try { localStorage.removeItem(HIST_KEY); } catch (e) {} }
  function showHistory() {
    var h = getHistory(); if (!h.length) return;
    var body = $("searchBody");
    var wrap = el("div", "search-history");
    var hdr = el("div", "history-header");
    hdr.appendChild(el("span", "note", "Tìm gần đây"));
    var clr = el("button", "history-clear", "Xóa"); clr.addEventListener("click", function () { clearHistory(); body.innerHTML = ""; body.appendChild(hintCenter(mode === "code" ? "Gõ mã bộ in ở góc phải dưới lá thẻ (cả mã Nhật -JP) để tra đúng bản phát hành." : "Gõ tên thẻ bằng tiếng Anh hoặc tiếng Nhật để tra rarity, bộ phát hành và giá.")); });
    hdr.appendChild(clr); wrap.appendChild(hdr);
    h.forEach(function (item) {
      var row = el("button", "history-item");
      var icon = el("span", "h-icon"); icon.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 8v4l3 3"/><circle cx="12" cy="12" r="9"/></svg>';
      var text = el("span", "h-text", item.name || item.q);
      var badge = el("span", "h-mode", item.mode === "code" ? "mã bộ" : "tên");
      row.appendChild(icon); row.appendChild(text); row.appendChild(badge);
      row.addEventListener("click", function () { setMode(item.mode); $("q").value = item.q; doSearch(item.q); });
      wrap.appendChild(row);
    });
    body.innerHTML = ""; body.appendChild(wrap);
  }
  tabs.forEach(function (t) { $(t.btn).addEventListener("click", function () { showTab(t.panel); }); });
  (function () { try { var s = localStorage.getItem(LS_THEME); if (s) document.documentElement.setAttribute("data-theme", s); } catch (e) {} })();
  $("themeBtn").addEventListener("click", function () { var cur = document.documentElement.getAttribute("data-theme"); var isDark = cur ? cur === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches; var next = isDark ? "light" : "dark"; document.documentElement.setAttribute("data-theme", next); try { localStorage.setItem(LS_THEME, next); } catch (e) {} });

  // ============ API ============
  function searchByName(q) { return fetch(API + "?fname=" + encodeURIComponent(q) + "&num=24&offset=0").then(function (r) { if (r.status === 400) return { data: [] }; if (!r.ok) throw 0; return r.json(); }).then(function (j) { return (j && j.data) || []; }); }
  function cardByFuzzy(name) {
    return fetch(API + "?fname=" + encodeURIComponent(name)).then(function (r) { if (r.status === 400) return { data: [] }; if (!r.ok) throw 0; return r.json(); })
      .then(function (j) { var a = (j && j.data) || []; if (!a.length) return null; var ex = a.filter(function (c) { return (c.name || "").toLowerCase() === name.toLowerCase(); }); return ex[0] || a[0]; });
  }
  function cardById(id) { return fetch(API + "?id=" + encodeURIComponent(id)).then(function (r) { if (r.status === 400) return null; if (!r.ok) throw 0; return r.json(); }).then(function (j) { return (j && j.data && j.data[0]) || null; }).catch(function () { return null; }); }
  function lookupSetCode(c) { return fetch(SETINFO + "?setcode=" + encodeURIComponent(c)).then(function (r) { if (r.status === 400) return null; if (!r.ok) throw 0; return r.json(); }).then(function (j) { return (j && j.id) ? j : null; }); }
  // Yugipedia: mã bộ (mọi vùng, kể cả -JP) -> tên thẻ tiếng Anh (trang redirect)
  function yugiResolveCode(code) {
    var u = YUGI + "?action=query&titles=" + encodeURIComponent(code) + "&redirects=1&format=json&origin=*";
    return fetch(u).then(function (r) { if (!r.ok) throw 0; return r.json(); }).then(function (j) {
      var q = (j && j.query) || {}; var rd = q.redirects || [];
      if (rd.length && rd[0].to) return rd[0].to;
      var pages = q.pages || {};
      for (var k in pages) { var p = pages[k]; if (p && !("missing" in p) && p.title && p.title.toUpperCase() !== code.toUpperCase()) return p.title; }
      return null;
    });
  }
  // Lấy rarity (foil) của một mã in cụ thể từ bảng in trên Yugipedia (dùng cho mã Nhật/ngôn ngữ khác)
  function yugiPrintInfo(cardName, code) {
    var u = YUGI + "?action=parse&page=" + encodeURIComponent(cardName) + "&prop=text&format=json&origin=*";
    return fetch(u).then(function (r) { if (!r.ok) throw 0; return r.json(); }).then(function (j) {
      var htmlStr = j && j.parse && j.parse.text && j.parse.text["*"]; if (!htmlStr) return null;
      var doc = new DOMParser().parseFromString(htmlStr, "text/html");
      var rows = doc.querySelectorAll("tr"); var up = code.toUpperCase();
      var rarities = [], setName = "";
      for (var i = 0; i < rows.length; i++) {
        var tds = rows[i].querySelectorAll("td,th"); var texts = [];
        for (var k = 0; k < tds.length; k++) { var tx = (tds[k].textContent || "").trim(); if (tx) texts.push(tx); }
        var ci = -1; for (var m = 0; m < texts.length; m++) { if (texts[m].toUpperCase() === up) { ci = m; break; } }
        if (ci >= 0) {
          if (!setName) setName = texts[ci + 1] || "";
          var last = (texts[texts.length - 1] || "").replace(/([a-z.\)])([A-Z])/g, "$1|$2"); // tách nhiều rarity dính nhau
          last.split("|").forEach(function (x) { x = x.trim(); if (x && rarities.indexOf(x) < 0) rarities.push(x); });
        }
      }
      return rarities.length ? { rarities: rarities, setName: setName } : null;
    }).catch(function () { return null; });
  }
  // Tra mã bất kỳ: TCG (YGOPRODeck) trước, không có thì Nhật/khác qua Yugipedia
  function resolveSetCodeAny(code) {
    return lookupSetCode(code).then(function (hit) {
      if (hit) return { type: "ygopro", hit: hit };
      return yugiResolveCode(code).then(function (name) {
        if (!name) return null;
        return cardByFuzzy(name).then(function (card) { return { type: "yugi", card: card, name: name }; });
      }).catch(function () { return null; });
    });
  }

  // ============ JAPANESE INDEX (ygoresources) ============
  var JP = (function () {
    var idx = null, keys = null, loading = null;
    function load() { if (idx) return Promise.resolve(idx); if (loading) return loading; loading = fetch(JA_IDX).then(function (r) { if (!r.ok) throw 0; return r.json(); }).then(function (j) { idx = j; keys = Object.keys(j); try { localStorage.setItem("ygo_ja_at", String(Date.now())); } catch (e) {} return idx; }); return loading; }
    function norm(s) { return (s || "").replace(/\s+/g, "").replace(/[・.,。、｜|:：;；]/g, ""); }
    function bigrams(s) { var a = []; if (s.length < 2) return [s]; for (var i = 0; i < s.length - 1; i++) a.push(s.substr(i, 2)); return a; }
    function dice(a, b) { var A = bigrams(a), B = bigrams(b); if (!A.length || !B.length) return a === b ? 1 : 0; var m = {}; A.forEach(function (g) { m[g] = (m[g] || 0) + 1; }); var hit = 0; B.forEach(function (g) { if (m[g] > 0) { hit++; m[g]--; } }); return 2 * hit / (A.length + B.length); }
    function match(q) {
      if (!keys) return []; q = norm(q); if (!q) return [];
      var out = [], seen = {};
      // 1) khớp chính xác (sau chuẩn hóa)
      for (var i = 0; i < keys.length; i++) { var k = keys[i]; if (norm(k) === q && !seen[k]) { out.push({ name: k, ids: idx[k], score: 1 }); seen[k] = 1; } }
      // 2) chứa nhau + tương đồng bigram
      var scored = [];
      for (var j = 0; j < keys.length; j++) {
        var key = keys[j]; if (seen[key]) continue; var nk = norm(key); if (!nk) continue; var s;
        if (nk.indexOf(q) >= 0 || q.indexOf(nk) >= 0) s = 0.6 + 0.4 * Math.min(nk.length, q.length) / Math.max(nk.length, q.length);
        else s = dice(nk, q);
        if (s >= 0.34) scored.push({ name: key, ids: idx[key], score: s });
      }
      scored.sort(function (a, b) { return b.score - a.score; });
      for (var n = 0; n < scored.length && out.length < 24; n++) { if (!seen[scored[n].name]) { out.push(scored[n]); seen[scored[n].name] = 1; } }
      return out.slice(0, 24);
    }
    function card(konamiId) { return fetch(YGORES + "/card/" + konamiId).then(function (r) { if (!r.ok) throw 0; return r.json(); }).then(function (j) { return (j && j.cardData) || {}; }); }
    return { load: load, match: match, card: card };
  })();

  // ============ DỊCH TIẾNG VIỆT ============
  var VI = (function () {
    function ls(k) { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } }
    function akey() { return ls("ygo_key_anthropic") || CFG.anthropicApiKey || ""; }
    function amodel() { return ls("ygo_model_anthropic") || CFG.anthropicModel || "claude-3-5-haiku-latest"; }
    function gkey() { return ls("ygo_key_gemini") || CFG.geminiApiKey || ""; }
    function gmodel() { return CFG.geminiModel || "gemini-2.0-flash"; }
    function ver() { return akey() ? "cl1" : gkey() ? "ai1" : "mt1"; }   // khóa cache theo nguồn dịch
    var GLOSS = [
      ["Special Summon", "Triệu hồi Đặc biệt"], ["Normal Summon", "Triệu hồi Thường"], ["Flip Summon", "Triệu hồi Lật"],
      ["Tribute", "Hiến tế"], ["banish", "loại khỏi trò chơi"], ["Graveyard", "Mộ bài"], ["GY", "Mộ bài"],
      ["Extra Deck", "Bộ bài Phụ"], ["Main Deck", "Bộ bài chính"], ["Deck", "Bộ bài"], ["hand", "trên tay"],
      ["Level", "Cấp"], ["Rank", "Hạng"], ["once per turn", "một lần mỗi lượt"], ["End Phase", "Pha Kết thúc"],
      ["Attack Position", "Thế Công"], ["Defense Position", "Thế Thủ"], ["face-down", "úp"], ["face-up", "ngửa"],
      ["Spell Card", "lá Phép"], ["Trap Card", "lá Bẫy"], ["Monster Card", "lá Quái thú"], ["Fusion", "Dung hợp"],
      ["Continuous", "Duy trì"], ["Equip", "Trang bị"], ["Field Spell", "Phép Sân"], ["draw", "rút"], ["destroy", "phá hủy"]
    ];
    function applyGloss(t) { GLOSS.forEach(function (g) { t = t.replace(new RegExp("\\b" + g[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "gi"), g[1]); }); return t; }
    function cacheGet(id) { try { var r = localStorage.getItem("ygo_vi_" + ver() + "_" + id); return r ? JSON.parse(r) : null; } catch (e) { return null; } }
    function cacheSet(id, o) { try { localStorage.setItem("ygo_vi_" + ver() + "_" + id, JSON.stringify(o)); } catch (e) {} }
    function splitChunks(t, max) { var out = [], s = (t || "").replace(/\s+/g, " ").trim(); while (s.length > max) { var cut = s.lastIndexOf(". ", max); if (cut < 80) cut = s.lastIndexOf(" ", max); if (cut < 0) cut = max; out.push(s.slice(0, cut + 1)); s = s.slice(cut + 1); } if (s) out.push(s); return out; }
    var VI_PROMPT = "Dịch văn bản hiệu ứng lá bài Yu-Gi-Oh sau sang tiếng Việt tự nhiên, ĐÚNG CHỨC NĂNG (không dịch word-by-word), đúng thuật ngữ game: Special Summon=Triệu hồi Đặc biệt, Normal Summon=Triệu hồi Thường, Tribute=Hiến tế, banish=loại khỏi trò chơi, Graveyard=Mộ bài, Deck=Bộ bài, hand=trên tay, draw=rút, destroy=phá hủy, Level=Cấp, once per turn=một lần mỗi lượt. Chỉ trả về bản dịch, không thêm giải thích.\n\n";
    function claude(text) {
      return fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-api-key": akey(), "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" }, body: JSON.stringify({ model: amodel(), max_tokens: 1024, messages: [{ role: "user", content: VI_PROMPT + text }] }) })
        .then(function (r) { if (!r.ok) throw 0; return r.json(); })
        .then(function (j) { var t = j && j.content && j.content[0] && j.content[0].text; if (!t) throw 0; return { vi: t.trim(), src: "Claude" }; });
    }
    function gemini(text) {
      var url = "https://generativelanguage.googleapis.com/v1beta/models/" + gmodel() + ":generateContent?key=" + encodeURIComponent(gkey());
      return fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ contents: [{ parts: [{ text: VI_PROMPT + text }] }], generationConfig: { temperature: 0.2 } }) })
        .then(function (r) { if (!r.ok) throw 0; return r.json(); })
        .then(function (j) { var t = j && j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts && j.candidates[0].content.parts[0].text; if (!t) throw 0; return { vi: t.trim(), src: "AI" }; });
    }
    function mymemory(text) {
      return Promise.all(splitChunks(text, 450).map(function (ch) {
        return fetch("https://api.mymemory.translated.net/get?langpair=en|vi&q=" + encodeURIComponent(ch)).then(function (r) { return r.json(); }).then(function (j) { return (j && j.responseData && j.responseData.translatedText) || ""; });
      })).then(function (parts) { var v = applyGloss(parts.join(" ")); if (!v.trim()) throw 0; return { vi: v, src: "máy dịch" }; });
    }
    function translate(id, text) {
      if (!text) return Promise.resolve(null);
      var c = cacheGet(id); if (c && c.vi) return Promise.resolve(c);
      var p;
      if (akey()) p = claude(text).catch(function () { return gkey() ? gemini(text).catch(function () { return mymemory(text); }) : mymemory(text); });
      else if (gkey()) p = gemini(text).catch(function () { return mymemory(text); });
      else p = mymemory(text);
      return p.then(function (res) { if (res && res.vi) cacheSet(id, res); return res; });
    }
    return {
      translate: translate,
      activeName: function () { return akey() ? "Claude" : gkey() ? "Gemini" : "Dịch máy"; },
      getSettings: function () { return { anthropic: ls("ygo_key_anthropic"), anthropicModel: ls("ygo_model_anthropic") || CFG.anthropicModel || "claude-3-5-haiku-latest", gemini: ls("ygo_key_gemini") }; },
      saveSettings: function (o) {
        try {
          if (o.anthropic != null) { o.anthropic ? localStorage.setItem("ygo_key_anthropic", o.anthropic) : localStorage.removeItem("ygo_key_anthropic"); }
          if (o.anthropicModel != null) { o.anthropicModel ? localStorage.setItem("ygo_model_anthropic", o.anthropicModel) : localStorage.removeItem("ygo_model_anthropic"); }
          if (o.gemini != null) { o.gemini ? localStorage.setItem("ygo_key_gemini", o.gemini) : localStorage.removeItem("ygo_key_gemini"); }
        } catch (e) {}
      }
    };
  })();

  // Chú thích phân loại foil / rarity (tiếng Việt) — popup tham khảo
  var FOIL_GUIDE = [
    { r: "Common (C)", d: "Không foil. Chữ tên màu đen, tranh in thường — loại phổ biến nhất." },
    { r: "Rare (R)", d: "Chữ tên màu bạc ánh kim; tranh in thường (không lấp lánh)." },
    { r: "Super Rare (SR)", d: "Phần TRANH có foil holo lấp lánh; chữ tên vẫn màu đen." },
    { r: "Ultra Rare (UR)", d: "Tranh holo + chữ tên màu VÀNG ánh kim." },
    { r: "Ultimate Rare (UtR)", d: "Nổi 3D (dập nổi) ở tranh, viền và chữ — sờ thấy gồ ghề." },
    { r: "Secret Rare (ScR)", d: "Foil kẻ chéo ánh cầu vồng phủ cả tranh lẫn tên; lấp lánh mạnh." },
    { r: "Prismatic / Platinum Secret", d: "Biến thể Secret: Prismatic foil đường thẳng lăng trụ; Platinum nền ánh bạch kim." },
    { r: "Ghost Rare", d: "Hiệu ứng 3D mờ ảo, hình như nổi khối; rất hiếm." },
    { r: "Starlight / Alternate Rare", d: "Foil kim cương lấp lánh phủ TOÀN THẺ kể cả viền; cực hiếm." },
    { r: "Collector's Rare (CR)", d: "Foil đen ánh kim, nổi nhẹ; chỉ có ở một số bộ sưu tầm." },
    { r: "Quarter Century Secret (QCSR)", d: "Foil kỷ niệm 25 năm, có logo '25', ánh bạc cầu vồng." },
    { r: "Gold / Premium Gold Rare", d: "Chữ tên và viền mạ vàng; bộ Gold Series." },
    { r: "Parallel Rare (Duel Terminal)", d: "Foil song song phủ toàn thẻ, hay thấy ở thẻ Duel Terminal." }
  ];
  function openFoilGuide() {
    var sheet = buildSheet();
    sheet.appendChild(el("h2", null, "Phân loại foil / rarity"));
    sheet.appendChild(el("p", "note", "Nghiêng thẻ dưới ánh sáng, xem vùng nào phản quang và màu chữ tên để đoán loại:"));
    var list = el("div", "foil-guide-list");
    FOIL_GUIDE.forEach(function (g) { var row = el("div"); var t = el("div", "foil-guide-label"); t.appendChild(rarChip(g.r.replace(/\s*\(.*/, ""))); t.appendChild(document.createTextNode(" " + g.r)); row.appendChild(t); row.appendChild(el("div", "note", g.d)); list.appendChild(row); });
    sheet.appendChild(list);
    sheet.appendChild(el("p", "note", "Lưu ý: cách gọi rarity thay đổi theo bộ/khu vực (TCG, OCG, Asian). Muốn chắc chắn, tra bằng mã bộ ở góc phải dưới lá."));
    var close = el("button", "btn", "Đóng"); close.addEventListener("click", closeSheet); sheet.appendChild(close);
  }

  // Màn Cài đặt: dán key dịch (lưu trên máy, không cần sửa file)
  function settingsField(labelText, val, type) {
    var w = el("div"); w.appendChild(label(labelText));
    var f = el("label", "field"); var i = el("input"); i.type = type || "text"; i.value = val || ""; i.autocapitalize = "off"; i.autocomplete = "off"; i.spellcheck = false; f.appendChild(i); w.appendChild(f); w._input = i; return w;
  }
  function openSettings() {
    var s = VI.getSettings();
    var sheet = buildSheet();

    // --- Đồng bộ điện thoại ↔ máy tính ---
    // --- Dữ liệu & cập nhật ---
    sheet.appendChild(el("h2", null, "Dữ liệu & cập nhật"));
    var jaAt = ""; try { var t0 = Number(localStorage.getItem("ygo_ja_at") || 0); if (t0) jaAt = new Date(t0).toLocaleDateString("vi-VN"); } catch (e) {}
    var auAt = ""; try { var ta = Number(localStorage.getItem("ygo_auto_update") || 0); if (ta) auAt = new Date(ta).toLocaleString("vi-VN"); } catch (e) {}
    var knownSets = 0; try { knownSets = Object.keys(JSON.parse(localStorage.getItem("ygo_known_sets") || "{}")).length; } catch (e) {}
    sheet.appendChild(el("p", "note", "Tự động cập nhật mã bài mới, hình ảnh & foil mỗi 6 giờ." + (auAt ? " Lần cuối: " + auAt + "." : "") + (knownSets ? " Đang theo dõi " + knownSets + " bộ bài." : "") + (jaAt ? " Kho tên Nhật: " + jaAt + "." : "")));
    var refBtn = el("button", "btn ghost full-width", "↻ Làm mới dữ liệu & bản app");
    refBtn.addEventListener("click", function () { refBtn.disabled = true; refBtn.textContent = "Đang làm mới…"; var p = (window.caches ? caches.keys().then(function (ks) { return Promise.all(ks.map(function (k) { return caches.delete(k); })); }) : Promise.resolve()); p.catch(function () {}).then(function () { try { localStorage.removeItem("ygo_ja_at"); } catch (e) {} setTimeout(function () { location.reload(); }, 400); }); });
    sheet.appendChild(refBtn);
    var hr0 = el("div", "hr-sep"); sheet.appendChild(hr0);

    sheet.appendChild(el("h2", null, "Đồng bộ nhiều máy"));
    var syncState = Store.mode === "cloud" ? ("Đang đồng bộ" + (Store.user ? " · " + (Store.user.email || "") : "")) : (cloudConfigured() ? "Đã cấu hình — vào tab Bộ sưu tập để đăng nhập" : "Chưa bật (chỉ lưu trên máy này)");
    sheet.appendChild(el("p", "note", "Trạng thái: " + syncState + ". Dán 2 thông tin Supabase dưới đây rồi Lưu; sau đó vào tab Bộ sưu tập đăng nhập bằng email trên cả 2 máy."));
    var cf = sbConf();
    var sbUrlF = settingsField("Supabase Project URL", (function () { try { return localStorage.getItem("ygo_sb_url") || CFG.supabaseUrl || ""; } catch (e) { return CFG.supabaseUrl || ""; } })(), "text");
    var sbKeyF = settingsField("Supabase key (anon eyJ… hoặc publishable sb_publishable_…)", (function () { try { return localStorage.getItem("ygo_sb_key") || CFG.supabaseAnonKey || ""; } catch (e) { return CFG.supabaseAnonKey || ""; } })(), "password");
    sheet.appendChild(sbUrlF); sheet.appendChild(sbKeyF);
    sheet.appendChild(el("p", "note", "Supabase → Settings → API Keys: dùng “Publishable key” (sb_publishable_…) hoặc legacy “anon public” (eyJ…). TUYỆT ĐỐI không dùng Secret/service_role."));
    var sbSave = el("button", "btn full-width", "Lưu & bật đồng bộ");
    sbSave.addEventListener("click", function () {
      var u = sbUrlF._input.value.trim(), k = sbKeyF._input.value.trim();
      try { u ? localStorage.setItem("ygo_sb_url", u) : localStorage.removeItem("ygo_sb_url"); k ? localStorage.setItem("ygo_sb_key", k) : localStorage.removeItem("ygo_sb_key"); } catch (e) {}
      toast("Đã lưu — đang tải lại…"); setTimeout(function () { location.reload(); }, 700);
    });
    sheet.appendChild(sbSave);

    // --- Dịch tiếng Việt ---
    var hr = el("div", "hr-sep"); sheet.appendChild(hr);
    sheet.appendChild(el("h2", null, "Dịch tiếng Việt"));
    sheet.appendChild(el("p", "note", "Đang dùng: " + VI.activeName() + ". Ưu tiên Claude → Gemini → dịch máy. Để trống cả hai key = dịch máy miễn phí."));
    var aKeyF = settingsField("Claude API key (Anthropic)", s.anthropic, "password");
    var aModelF = settingsField("Model Claude", s.anthropicModel, "text");
    var gKeyF = settingsField("Gemini API key (tùy chọn)", s.gemini, "password");
    sheet.appendChild(aKeyF); sheet.appendChild(aModelF); sheet.appendChild(gKeyF);
    var links = el("p", "note"); links.textContent = "Lấy key: Claude — console.anthropic.com · Gemini (free) — aistudio.google.com/apikey"; sheet.appendChild(links);
    var foot = el("div", "sheet-foot");
    var clear = el("button", "btn ghost", "Xóa key dịch"); clear.addEventListener("click", function () { VI.saveSettings({ anthropic: "", anthropicModel: "", gemini: "" }); toast("Đã xóa key — dùng dịch máy"); closeSheet(); });
    var save = el("button", "btn", "Lưu key dịch");
    save.addEventListener("click", function () { VI.saveSettings({ anthropic: aKeyF._input.value.trim(), anthropicModel: aModelF._input.value.trim(), gemini: gKeyF._input.value.trim() }); toast("Đã lưu — đang dùng " + VI.activeName()); closeSheet(); });
    foot.appendChild(clear); foot.appendChild(save); sheet.appendChild(foot);
  }

  // ============ SEARCH ============
  var mode = "name", currentResults = [];
  function setMode(m) { mode = m; Array.prototype.forEach.call($("modeSeg").querySelectorAll("button"), function (x) { x.setAttribute("aria-pressed", x.getAttribute("data-mode") === m ? "true" : "false"); }); $("q").placeholder = m === "code" ? "Mã bộ (vd: RA01-EN001 / YAS3-JP003)" : "Tên thẻ — Anh hoặc Nhật (青眼の白龍)"; }
  $("modeSeg").addEventListener("click", function (e) { var b = e.target.closest("button[data-mode]"); if (!b) return; setMode(b.getAttribute("data-mode")); $("q").value = ""; $("searchBody").innerHTML = '<p class="hint center">' + (mode === "code" ? "Gõ mã bộ in ở góc phải dưới lá thẻ (cả mã Nhật -JP) để tra đúng bản phát hành." : "Gõ tên thẻ bằng tiếng Anh hoặc tiếng Nhật để tra rarity, bộ phát hành và giá.") + "</p>"; });

  function imgFade(img) { img.classList.add("img-fade"); if (img.complete && img.naturalWidth) { img.classList.add("loaded"); } else { img.onload = function () { this.classList.add("loaded"); }; } return img; }
  // Preload ảnh rồi mới swap src — tránh race condition khi ảnh cũ đang load
  function swapMainImg(target, thumbUrl, fullUrl, fallbackFull, fallbackSmall) {
    if (!target) return;
    // Bước 1: hiện thumbnail ngay lập tức (đã chứng minh load được)
    target.src = thumbUrl; target.setAttribute("data-full", fullUrl);
    target.classList.add("loaded");
    // Bước 2: preload full-size, swap khi sẵn
    var pre = new Image();
    pre.onload = function () { target.src = fullUrl; };
    pre.onerror = function () { /* giữ thumbnail, không fallback */ };
    pre.src = fullUrl;
    // onerror cho thumbnail (nếu cả thumb cũng lỗi)
    target.onerror = function () { this.src = fallbackFull; this.setAttribute("data-full", fallbackFull); this.onerror = function () { this.src = fallbackSmall; }; };
  }
  function openLightbox(src, alt) {
    var lb = document.createElement("div"); lb.className = "lightbox";
    var img = document.createElement("img"); img.src = src; img.alt = alt || "";
    var btn = document.createElement("button"); btn.className = "lightbox-close"; btn.innerHTML = "✕";
    function close() { lb.classList.remove("show"); setTimeout(function () { lb.remove(); }, 260); }
    btn.addEventListener("click", close);
    lb.addEventListener("click", function (e) { if (e.target === lb) close(); });
    lb.appendChild(img); lb.appendChild(btn); document.body.appendChild(lb);
    requestAnimationFrame(function () { lb.classList.add("show"); });
  }
  function renderResults(list) {
    currentResults = list; var body = $("searchBody"); body.innerHTML = "";
    if (!list.length) { body.appendChild(hintCenter("Không tìm thấy thẻ khớp. Thử tên khác hoặc kiểm tra chính tả.")); return; }
    var wrap = el("div", "results");
    list.forEach(function (c, i) {
      var row = el("button", "card-row"); row.style.animationDelay = (i * 30) + "ms";
      var img = el("img"); img.loading = "lazy"; img.alt = c.name; img.src = IMG + c.id + ".jpg"; img.onerror = function () { this.classList.add("img-hidden"); }; imgFade(img);
      var meta = el("div", "meta"); meta.appendChild(el("div", "nm", c.name)); meta.appendChild(el("div", "ty", c.humanReadableCardType || c.type || ""));
      var chev = el("span", "chev"); chev.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m9 18 6-6-6-6"/></svg>';
      row.appendChild(img); row.appendChild(meta); row.appendChild(chev);
      row.addEventListener("click", function () { renderDetail(c, null, null); });
      wrap.appendChild(row);
    });
    body.appendChild(wrap);
  }

  function doSearch(q) {
    q = (q || "").trim(); var body = $("searchBody");
    if (mode === "code") {
      var code = q.toUpperCase();                 // mã bộ: hoa/thường đều được
      if (code.length < 3) { toast("Nhập mã bộ (vd: LOB-005)"); return; }
      saveLast("code", q);
      body.innerHTML = '<p class="hint center"><span class="spin"></span> Đang tra mã ' + escapeHtml(code) + '…</p>';
      resolveSetCodeAny(code).then(function (res) {
        if (!res) { body.innerHTML = ""; body.appendChild(hintCenter("Không tìm thấy mã “" + code + "”. Kiểm tra lại dấu gạch/chữ, hoặc thử tra theo tên.")); return; }
        if (res.type === "ygopro") { (res.hit.id ? cardById(res.hit.id) : cardByFuzzy(res.hit.name)).then(function (card) { if (card) renderDetail(card, null, { codeView: res.hit.set_code }); else renderMiniDetail(res.hit); }).catch(function () { renderMiniDetail(res.hit); }); }
        else if (res.type === "yugi") { if (res.card) renderDetail(res.card, null, { codeNote: code + " → " + res.card.name, codeView: code }); else { body.innerHTML = ""; body.appendChild(hintCenter("Mã “" + code + "” là thẻ: " + res.name + " (chưa có dữ liệu giá/ảnh TCG).")); } }
      }).catch(function () { body.innerHTML = ""; body.appendChild(hintRetry("Lỗi kết nối.", function () { doSearch(q); })); });
      return;
    }
    // mode name
    if (hasJapanese(q)) { saveLast("name", q); runJapaneseSearch(q); return; }
    if (q.length < 2) { toast("Nhập ít nhất 2 ký tự"); return; }
    saveLast("name", q);
    body.innerHTML = '<p class="hint center"><span class="spin"></span> Đang tìm…</p>';
    searchByName(q).then(renderResults).catch(function () { body.innerHTML = ""; body.appendChild(hintRetry("Lỗi kết nối.", function () { doSearch(q); })); });
  }
  $("goBtn").addEventListener("click", function () { closeSuggest(); doSearch($("q").value); });
  $("q").addEventListener("focus", function () { if (!this.value.trim()) showHistory(); });
  $("q").addEventListener("keydown", function (e) {
    if (e.key === "Enter") { closeSuggest(); doSearch(this.value); return; }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); navSuggest(e.key === "ArrowDown" ? 1 : -1); return; }
    if (e.key === "Escape") { closeSuggest(); return; }
  });

  // ============ GỢI Ý KHI GÕ (autocomplete) ============
  var sugTimer = 0, sugReq = 0, sugIdx = -1;
  function closeSuggest() { var box = $("suggestBox"); box.innerHTML = ""; box.classList.remove("open"); sugIdx = -1; }
  function navSuggest(dir) {
    var items = $("suggestBox").querySelectorAll(".sug-item");
    if (!items.length) return;
    if (sugIdx >= 0 && sugIdx < items.length) items[sugIdx].classList.remove("active");
    sugIdx += dir;
    if (sugIdx < 0) sugIdx = items.length - 1;
    if (sugIdx >= items.length) sugIdx = 0;
    items[sugIdx].classList.add("active");
    items[sugIdx].scrollIntoView({ block: "nearest" });
  }
  function pickSuggest(card) {
    closeSuggest();
    $("q").value = card.name;
    renderDetail(card);
  }
  function pickCodeSuggest(code) {
    closeSuggest();
    $("q").value = code;
    doSearch(code);
  }
  function showSuggestions(cards) {
    var box = $("suggestBox"); box.innerHTML = ""; sugIdx = -1;
    if (!cards.length) { box.classList.remove("open"); return; }
    cards.slice(0, 5).forEach(function (c) {
      var row = el("div", "sug-item");
      var imgId = c.card_images && c.card_images[0] ? c.card_images[0].id : c.id;
      var img = el("img"); img.src = IMG + imgId + ".jpg"; img.alt = ""; img.loading = "lazy";
      img.onerror = function () { this.classList.add("img-gone"); };
      var nm = el("span", "sug-name", c.name);
      var ty = el("span", "sug-type", (c.type || "").replace(/ Card$/, ""));
      row.appendChild(img); row.appendChild(nm); row.appendChild(ty);
      row.addEventListener("mousedown", function (e) { e.preventDefault(); pickSuggest(c); });
      box.appendChild(row);
    });
    box.classList.add("open");
  }

  // ---- Gợi ý thẻ theo mã bộ ----
  var setsCache = null, setsLoading = null;
  var setCardsCache = {};  // cache theo set_name -> flat list
  function loadSets() {
    if (setsCache) return Promise.resolve(setsCache);
    if (setsLoading) return setsLoading;
    setsLoading = fetch("https://db.ygoprodeck.com/api/v7/cardsets.php")
      .then(function (r) { if (!r.ok) throw 0; return r.json(); })
      .then(function (arr) { setsCache = arr || []; return setsCache; })
      .catch(function () { setsCache = []; return setsCache; });
    return setsLoading;
  }
  function findSetsByPrefix(prefix) {
    // Tìm TẤT CẢ set có set_code khớp prefix (exact hoặc startsWith)
    if (!setsCache) return [];
    var up = prefix.toUpperCase();
    var exact = [], startsWith = [];
    for (var i = 0; i < setsCache.length; i++) {
      var sc = (setsCache[i].set_code || "").toUpperCase();
      if (sc === up) exact.push(setsCache[i]);
      else if (sc.indexOf(up) === 0) startsWith.push(setsCache[i]);
    }
    // exact trước, rồi startsWith, giới hạn 3 set để không fetch quá nhiều
    return exact.concat(startsWith).slice(0, 3);
  }
  function loadSetCards(setName) {
    if (setCardsCache[setName]) return Promise.resolve(setCardsCache[setName]);
    return fetch(API + "?cardset=" + encodeURIComponent(setName))
      .then(function (r) { if (r.status === 400) return { data: [] }; if (!r.ok) throw 0; return r.json(); })
      .then(function (j) {
        var cards = (j && j.data) || [];
        var flat = [];
        cards.forEach(function (c) {
          var imgId = c.card_images && c.card_images[0] ? c.card_images[0].id : c.id;
          (c.card_sets || []).forEach(function (s) {
            flat.push({ code: s.set_code || "", name: c.name, rarity: s.set_rarity || "", cardId: imgId });
          });
        });
        flat.sort(function (a, b) { return a.code.localeCompare(b.code); });
        setCardsCache[setName] = flat;
        return flat;
      })
      .catch(function () { return []; });
  }
  var yugiCache = {};  // cache prefix -> [{code, name}]
  function suggestViaYugipedia(q, up) {
    // Dùng Yugipedia opensearch để tìm mã OCG (JP/KR/AE...)
    var searchQ = up.indexOf("-") >= 0 ? up : up + "-";
    if (yugiCache[searchQ]) return Promise.resolve(yugiCache[searchQ]);
    return fetch(YUGI + "?action=opensearch&search=" + encodeURIComponent(searchQ) + "&limit=20&namespace=0&format=json")
      .then(function (r) { if (!r.ok) throw 0; return r.json(); })
      .then(function (arr) {
        var titles = (arr && arr[1]) || [];
        // Lọc chỉ những code thực sự bắt đầu bằng prefix người dùng gõ
        var codes = titles.filter(function (t) { return /^[A-Za-z0-9]+-[A-Za-z]*\d+$/.test(t) && t.toUpperCase().indexOf(up) === 0; });
        if (!codes.length) { yugiCache[searchQ] = []; return []; }
        // Batch resolve tên thẻ qua redirects (tối đa 10 codes mỗi lần)
        var batch = codes.slice(0, 10);
        return fetch(YUGI + "?action=query&titles=" + batch.map(encodeURIComponent).join("|") + "&redirects=1&format=json")
          .then(function (r2) { if (!r2.ok) throw 0; return r2.json(); })
          .then(function (j) {
            var rmap = {};
            ((j.query || {}).redirects || []).forEach(function (rd) { rmap[rd.from.toUpperCase()] = rd.to; });
            var results = batch.map(function (code) {
              var name = rmap[code.toUpperCase()] || code;
              // Tìm cardId từ YGOPRODeck theo tên (để có ảnh)
              return { code: code, name: name, rarity: "OCG", cardId: null };
            });
            yugiCache[searchQ] = results;
            return results;
          });
      })
      .catch(function () { return []; });
  }
  function suggestByCode(q) {
    var up = q.toUpperCase();
    var hasDash = up.indexOf("-") >= 0;
    var setPrefix = up.split("-")[0];
    // 1) tìm trong bộ sưu tập (instant)
    var colHits = [];
    Store.list().forEach(function (it) {
      if (it.setCode && it.setCode.toUpperCase().indexOf(up) === 0) {
        colHits.push({ code: it.setCode, name: it.name, rarity: it.rarity, cardId: it.cardId, thumb: it.thumb });
      }
    });
    return loadSets().then(function () {
      var matchedSets = findSetsByPrefix(setPrefix);
      // Nếu khớp ĐÚNG 1 set (exact) hoặc đã gõ dấu "-" → lấy thẻ trong set
      var exactSet = matchedSets.length > 0 && matchedSets[0].set_code.toUpperCase() === setPrefix;
      if (exactSet || (hasDash && matchedSets.length > 0)) {
        // Lấy thẻ từ set exact match (hoặc set đầu tiên nếu có dấu -)
        var targetSet = exactSet ? matchedSets[0] : matchedSets[0];
        return loadSetCards(targetSet.set_name).then(function (flat) {
          var apiHits = flat.filter(function (f) { return f.code.toUpperCase().indexOf(up) === 0; });
          apiHits.sort(function (a, b) { return a.code.localeCompare(b.code); });
          var seen = {}, merged = [];
          colHits.forEach(function (c) { if (!seen[c.code]) { seen[c.code] = 1; merged.push(c); } });
          apiHits.forEach(function (a) { if (!seen[a.code]) { seen[a.code] = 1; merged.push(a); } });
          return merged.slice(0, 5);
        });
      }
      // Khớp nhiều set hoặc prefix ngắn → hiện danh sách SET để chọn
      if (matchedSets.length > 0) {
        var setItems = matchedSets.slice(0, 5).map(function (s) {
          return { code: s.set_code, name: s.set_name, rarity: (s.num_of_cards || "") + " thẻ", cardId: null, isSet: true, img: s.set_image || "" };
        });
        // gộp collection + sets
        return colHits.slice(0, 2).concat(setItems).slice(0, 5);
      }
      // Không khớp set TCG nào → thử Yugipedia (mã OCG: JP/KR/AE...)
      return suggestViaYugipedia(q, up).then(function (yugiHits) {
        if (yugiHits.length) {
          var seen2 = {}, merged2 = [];
          colHits.forEach(function (c) { if (!seen2[c.code]) { seen2[c.code] = 1; merged2.push(c); } });
          yugiHits.forEach(function (a) { if (!seen2[a.code]) { seen2[a.code] = 1; merged2.push(a); } });
          return merged2.slice(0, 5);
        }
        // Cuối cùng thử cardsetsinfo cho mã chính xác TCG
        if (hasDash && up.length >= 5) {
          return fetch(SETINFO + "?setcode=" + encodeURIComponent(q))
            .then(function (r) { if (r.status === 400) return null; if (!r.ok) throw 0; return r.json(); })
            .then(function (hit) {
              if (hit && hit.id) {
                return [{ code: hit.set_code, name: hit.name, rarity: hit.set_rarity || "", cardId: hit.id }]
                  .concat(colHits.filter(function (c) { return c.code.toUpperCase() !== up; })).slice(0, 5);
              }
              return colHits.slice(0, 5);
            })
            .catch(function () { return colHits.slice(0, 5); });
        }
        return colHits.slice(0, 5);
      });
    }).catch(function () { return colHits.slice(0, 5); });
  }
  function showCodeSuggestions(items) {
    var box = $("suggestBox"); box.innerHTML = ""; sugIdx = -1;
    if (!items.length) { box.classList.remove("open"); return; }
    items.forEach(function (it) {
      var row = el("div", "sug-item");
      var imgSrc = it.thumb || (it.cardId ? IMG + it.cardId + ".jpg" : "") || it.img || "";
      if (imgSrc) {
        var img = el("img"); img.src = imgSrc; img.alt = ""; img.loading = "lazy";
        img.onerror = function () { this.classList.add("img-gone"); };
        row.appendChild(img);
      }
      var nm = el("span", "sug-name");
      if (it.isSet) {
        nm.innerHTML = '<b>' + escapeHtml(it.code) + '</b> — ' + escapeHtml(it.name);
      } else {
        nm.innerHTML = '<b>' + escapeHtml(it.code) + '</b> ' + escapeHtml(it.name);
      }
      var ty = el("span", "sug-type", it.rarity || "");
      row.appendChild(nm); row.appendChild(ty);
      row.addEventListener("mousedown", function (e) {
        e.preventDefault();
        if (it.isSet) {
          // Chọn set → điền mã set + dấu - để tiếp tục gõ
          closeSuggest();
          $("q").value = it.code + "-";
          $("q").focus();
          $("q").dispatchEvent(new Event("input"));
        } else {
          pickCodeSuggest(it.code);
        }
      });
      box.appendChild(row);
    });
    box.classList.add("open");
  }

  $("q").addEventListener("input", function () {
    var q = this.value.trim();
    clearTimeout(sugTimer);
    if (q.length < 2) { closeSuggest(); return; }
    if (mode === "code") {
      var seq2 = ++sugReq;
      sugTimer = setTimeout(function () {
        suggestByCode(q).then(function (items) { if (seq2 !== sugReq) return; showCodeSuggestions(items); });
      }, 250);
      return;
    }
    if (hasJapanese(q)) { closeSuggest(); return; }
    var seq = ++sugReq;
    sugTimer = setTimeout(function () {
      fetch(API + "?fname=" + encodeURIComponent(q) + "&num=5&offset=0")
        .then(function (r) { if (r.status === 400) return { data: [] }; if (!r.ok) throw 0; return r.json(); })
        .then(function (j) { if (seq !== sugReq) return; showSuggestions((j && j.data) || []); })
        .catch(function () { if (seq === sugReq) closeSuggest(); });
    }, 280);
  });
  $("q").addEventListener("blur", function () { setTimeout(closeSuggest, 150); });
  document.addEventListener("click", function (e) { if (!e.target.closest(".search-row")) closeSuggest(); });

  // ---- Japanese name search ----
  function runJapaneseSearch(q) {
    var body = $("searchBody");
    body.innerHTML = '<p class="hint center"><span class="spin"></span> Đang tải dữ liệu thẻ Nhật (lần đầu ~1MB)…</p>';
    JP.load().then(function () { renderJPCandidates(q, JP.match(q)); })
      .catch(function () { body.innerHTML = ""; body.appendChild(hintRetry("Không tải được dữ liệu thẻ Nhật.", function () { runJapaneseSearch(q); })); });
  }
  function renderJPCandidates(q, list) {
    var body = $("searchBody"); body.innerHTML = "";
    if (!list.length) { body.appendChild(hintCenter("Không khớp tên Nhật nào với “" + escapeHtml(q) + "”. Chụp rõ hơn, hoặc gõ lại tên/mã bộ.")); return; }
    if (list.length === 1) { showJP(list[0].ids[0]); return; }
    body.appendChild(el("div", "sec-title", "Có thể là (" + list.length + ") — chọn đúng thẻ của bạn"));
    var wrap = el("div", "results");
    list.forEach(function (c) {
      var row = el("button", "card-row");
      var meta = el("div", "meta"); var nm = el("div", "nm", c.name); meta.appendChild(nm); meta.appendChild(el("div", "ty", "Thẻ Yu-Gi-Oh (OCG)"));
      var chev = el("span", "chev"); chev.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m9 18 6-6-6-6"/></svg>';
      row.appendChild(meta); row.appendChild(chev);
      row.addEventListener("click", function () { showJP(c.ids[0]); });
      wrap.appendChild(row);
    });
    body.appendChild(wrap);
  }
  function showJP(konamiId) {
    var body = $("searchBody"); body.innerHTML = '<p class="hint center"><span class="spin"></span> Đang lấy thông tin thẻ…</p>';
    JP.card(konamiId).then(function (cd) {
      var en = cd.en && cd.en.name; var jpName = (cd.ja && cd.ja.name) || "";
      if (en) { cardByFuzzy(en).then(function (card) { if (card) renderDetail(card, null, { jpName: jpName }); else renderJPOnly(cd); }).catch(function () { renderJPOnly(cd); }); }
      else renderJPOnly(cd);
    }).catch(function () { body.innerHTML = ""; body.appendChild(hintCenter("Không lấy được thông tin thẻ. Thử lại.")); });
  }
  function renderJPOnly(cd) {
    var body = $("searchBody"); body.innerHTML = "";
    var back = el("button", "btn ghost sm back-btn", "‹ Quay lại"); back.addEventListener("click", function () { body.innerHTML = ""; body.appendChild(hintCenter("Tra cứu thẻ mới ở trên.")); }); body.appendChild(back);
    var loc = cd.ja || cd.ae || cd.en || {};
    // Layout detail-top có ảnh
    var top = el("div", "detail-top");
    var mainImg = el("img"); mainImg.id = "detailImg"; mainImg.alt = loc.name || "OCG";
    // Thử lấy ảnh từ bản in đầu tiên qua TCG Republic (sẽ cập nhật sau)
    mainImg.src = ""; mainImg.classList.add("img-hidden");
    mainImg.addEventListener("click", function () { if (this.src && !this.classList.contains("img-hidden")) openLightbox(this.getAttribute("data-full") || this.src, this.alt); });
    var info = el("div", "detail-info");
    info.appendChild(el("h2", null, loc.name || "Thẻ OCG"));
    var sl = el("div", "stat-line");
    if (cd.ja && cd.ja.name) addStat(sl, "Tên Nhật", cd.ja.name);
    if (loc.atk != null) addStat(sl, "ATK", loc.atk); if (loc.def != null) addStat(sl, "DEF", loc.def); if (loc.level != null) addStat(sl, "Level", loc.level);
    if (loc.attribute) addStat(sl, "Hệ", loc.attribute);
    info.appendChild(sl);
    if (loc.effectText) info.appendChild(el("div", "desc", loc.effectText));
    top.appendChild(mainImg); top.appendChild(info); body.appendChild(top);
    body.appendChild(el("p", "note", "Thẻ này chưa có bản TCG — tra foil/giá từ TCG Republic."));
    var prints = (cd.ja && cd.ja.prints) || [];
    if (prints.length) {
      body.appendChild(el("div", "sec-title", "Bản in tiếng Nhật (" + prints.length + ")"));
      var listWrap = el("div", "sets");
      // Hiển thị placeholder trước
      prints.slice(0, 30).forEach(function (p) {
        var row = el("div", "set-row foil-row"); row.setAttribute("data-code", p.code);
        var left = el("div", "foil-left"); var sc = el("div", "sc"); sc.appendChild(withMono(p.code)); left.appendChild(sc); if (p.date) left.appendChild(el("div", "sn", p.date));
        var price = el("div", "price tnum", '<span class="spin"></span>');
        var add = el("button", "add-btn", "+"); add.title = "Thêm vào bộ sưu tập";
        add.addEventListener("click", function () { openAddSheet({ id: 0, name: loc.name || "OCG", card_images: [] }, { set_code: p.code, set_name: "", set_rarity: "", set_price: 0 }, 0); });
        row.appendChild(left); row.appendChild(price); row.appendChild(add); listWrap.appendChild(row);
      });
      body.appendChild(listWrap);
      // Tra foil/giá TCG Republic cho từng mã (giới hạn 10 mã để không quá chậm)
      var codesToCheck = prints.slice(0, 10);
      var imgSet = false;
      codesToCheck.forEach(function (p) {
        tcgRepublicSearch(p.code, loc.name || "").then(function (repResult) {
          var repAll = repResult.all || [];
          if (!repAll.length) {
            // Cập nhật giá thành "—"
            var rows = listWrap.querySelectorAll('[data-code="' + p.code + '"]');
            rows.forEach(function (r) { var pd = r.querySelector(".price"); if (pd) pd.textContent = "—"; });
            return;
          }
          // Có foil data: thay thế row bằng foil rows chi tiết (tất cả art)
          var oldRows = listWrap.querySelectorAll('[data-code="' + p.code + '"]');
          var anchor = oldRows.length ? oldRows[0] : null;
          repAll.forEach(function (ri) {
            var row = el("div", "set-row match foil-row");
            if (ri.thumb) {
              var timg = el("img", "foil-thumb"); timg.src = ri.thumb; timg.alt = ri.label || ""; imgFade(timg);
              timg.title = "Bấm để xem ảnh foil";
              var foilBig = ri.thumb.replace(".l2_thumbnail.jpg", "").replace("_thumbnail", "");
              timg.addEventListener("click", (function (big, rar) { return function () {
                if (mainImg) { mainImg.src = big; mainImg.setAttribute("data-full", big); mainImg.alt = rar; mainImg.classList.remove("img-hidden"); }
                openLightbox(big, rar);
              }; })(foilBig, ri.label || ""));
              row.appendChild(timg);
              // Cập nhật ảnh chính với foil đầu tiên
              if (!imgSet) {
                imgSet = true;
                mainImg.src = foilBig; mainImg.setAttribute("data-full", foilBig); mainImg.classList.remove("img-hidden");
                mainImg.onerror = function () { this.classList.add("img-hidden"); };
              }
            }
            var left = el("div", "foil-left"); var sc = el("div", "sc"); sc.appendChild(withMono(p.code)); if (ri.label) sc.appendChild(rarChip(ri.label));
            left.appendChild(sc); if (p.date) left.appendChild(el("div", "sn", p.date));
            var priceDiv = el("div", "price tnum");
            if (ri.price > 0) {
              var pa = el("a", "price-link"); pa.href = ri.url; pa.target = "_blank"; pa.rel = "noopener noreferrer";
              pa.textContent = "$" + ri.price.toFixed(2); pa.title = "Xem trên TCG Republic";
              priceDiv.appendChild(pa);
            } else if (ri.url) {
              var pa2 = el("a", "price-link muted"); pa2.href = ri.url; pa2.target = "_blank"; pa2.rel = "noopener noreferrer";
              pa2.textContent = "Xem giá"; priceDiv.appendChild(pa2);
            } else { priceDiv.textContent = "—"; }
            var add = el("button", "add-btn", "+"); add.title = "Thêm vào bộ sưu tập";
            add.addEventListener("click", (function (rInfo) { return function () { openAddSheet({ id: 0, name: loc.name || "OCG", card_images: [] }, { set_code: p.code, set_name: "", set_rarity: rInfo.label || "", set_price: rInfo.price || 0 }, 0, rInfo.thumb || null); }; })(ri));
            row.appendChild(left); row.appendChild(priceDiv); row.appendChild(add);
            if (anchor) listWrap.insertBefore(row, anchor); else listWrap.appendChild(row);
          });
          // Xóa row placeholder cũ
          oldRows.forEach(function (r) { r.remove(); });
        }).catch(function () {
          var rows = listWrap.querySelectorAll('[data-code="' + p.code + '"]');
          rows.forEach(function (r) { var pd = r.querySelector(".price"); if (pd) pd.textContent = "—"; });
        });
      });
      // Mã còn lại (> 10): bỏ spinner
      prints.slice(10).forEach(function (p) {
        var rows = listWrap.querySelectorAll('[data-code="' + p.code + '"]');
        rows.forEach(function (r) { var pd = r.querySelector(".price"); if (pd) pd.textContent = "—"; });
      });
    }
    window.scrollTo(0, 0);
  }

  function addStat(c, k, v) { if (v == null || v === "") return; var s = el("span"); s.innerHTML = escapeHtml(k) + ": <b>" + escapeHtml(String(v)) + "</b>"; c.appendChild(s); }
  function priceText(p) { var n = Number(p); return n > 0 ? money(n) : "—"; }
  // Giá trung bình từ nhiều nguồn (chỉ USD), hiển thị 1 dòng duy nhất
  function avgPrice(c) {
    var cp = c.card_prices && c.card_prices[0]; if (!cp) return null;
    var vals = [cp.tcgplayer_price, cp.ebay_price, cp.amazon_price, cp.coolstuffinc_price].map(Number).filter(function (n) { return n > 0; });
    if (!vals.length) return null;
    var avg = vals.reduce(function (a, b) { return a + b; }, 0) / vals.length;
    return { avg: avg, count: vals.length };
  }
  function priceBlock(c) {
    var info = avgPrice(c); if (!info) return null;
    var wrap = el("div");
    var chip = el("span", "tag price-chip");
    chip.textContent = "Giá tham khảo: " + money(info.avg);
    wrap.appendChild(chip);
    wrap.appendChild(el("p", "note", "Trung bình " + info.count + " nguồn (TCGplayer, eBay, Amazon, CoolStuffInc)."));
    return wrap;
  }
  // TCG Republic: tìm giá bản Nhật theo mã
  // Trả về { map: {rarity: {price,url,label,thumb}}, all: [{price,url,label,thumb,pid}] }
  // map: giá thấp nhất mỗi rarity (cho price matching)
  // all: TẤT CẢ items kể cả nhiều art cùng rarity (cho hiển thị)
  function tcgRepublicParse(html, code) {
    var parser = new DOMParser();
    var doc = parser.parseFromString(html, "text/html");
    var links = doc.querySelectorAll('a.thumbnail_card[href*="product_page_"]');
    var map = {}, all = [], seenPid = {};
    links.forEach(function (a) {
      var alt = (a.querySelector("img") || {}).alt || "";
      var codeUpper = code.toUpperCase();
      var idx = alt.toUpperCase().indexOf(codeUpper);
      if (idx < 0) return;
      var rarity = alt.substring(idx + code.length).trim();
      if (!rarity) rarity = "Normal";
      var priceEl = a.querySelector(".price_with_unit_offscreen");
      var p = priceEl ? parseFloat(priceEl.textContent.replace(/[^0-9.]/g, "")) : 0;
      var href = a.getAttribute("href") || "";
      var fullUrl = href.startsWith("http") ? href : "https://tcgrepublic.com" + href;
      var pid = (href.match(/product_page_(\d+)/) || [])[1] || "";
      var imgEl = a.querySelector("img");
      var thumbSrc = imgEl ? (imgEl.getAttribute("src") || "") : "";
      if (thumbSrc && !thumbSrc.startsWith("http")) thumbSrc = "https://tcgrepublic.com" + thumbSrc;
      // map: giữ giá thấp nhất mỗi rarity
      if (!map[rarity] || (p > 0 && (map[rarity].price <= 0 || p < map[rarity].price))) {
        map[rarity] = { price: p, url: fullUrl, label: rarity, thumb: thumbSrc };
      }
      // all: mỗi product riêng biệt (theo pid hoặc thumb)
      var ukey = pid || thumbSrc || fullUrl;
      if (!seenPid[ukey]) {
        seenPid[ukey] = true;
        all.push({ price: p, url: fullUrl, label: rarity, thumb: thumbSrc, pid: pid });
      }
    });
    return { map: map, all: all };
  }
  // Lấy giá từ trang chi tiết sản phẩm TCG Republic (cho item "Not Available" trên search)
  function tcgRepublicDetailPrice(url) {
    return fetchWithTimeout(TCGREP_PROXY + encodeURIComponent(url), 12000)
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function (data) {
        var html = data && data.contents ? data.contents : "";
        if (!html) return 0;
        var parser = new DOMParser();
        var doc = parser.parseFromString(html, "text/html");
        // Giá trên trang chi tiết: .price_with_unit hoặc .selling_price hoặc itemprop="price"
        var priceEl = doc.querySelector('.price_with_unit, [itemprop="price"], .selling_price');
        if (priceEl) {
          var val = priceEl.getAttribute("content") || priceEl.textContent || "";
          var p = parseFloat(val.replace(/[^0-9.]/g, ""));
          if (p > 0) return p;
        }
        // Fallback: tìm pattern $XX,XXX.XX trong HTML
        var m = html.match(/\$[\d,]+\.\d{2}/);
        if (m) { var p2 = parseFloat(m[0].replace(/[^0-9.]/g, "")); if (p2 > 0) return p2; }
        return 0;
      })
      .catch(function () { return 0; });
  }
  function fetchWithTimeout(url, ms) {
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, ms);
    return fetch(url, { signal: ctrl.signal }).finally(function () { clearTimeout(timer); });
  }
  // Trả về { map: {rarity: bestItem}, all: [tất cả items] }
  // Backward compat: nếu chỉ dùng như object thì .map là giá thấp nhất/rarity
  function _tcgRepFetch(code) {
    var target = TCGREP_SEARCH + "?q=" + encodeURIComponent(code) + "&Category=34";
    return fetchWithTimeout(TCGREP_PROXY + encodeURIComponent(target), 15000)
      .then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      })
      .then(function (data) {
        var html = data && data.contents ? data.contents : "";
        if (!html || html.length < 500) throw new Error("empty");
        var result = tcgRepublicParse(html, code);
        if (!Object.keys(result.map).length) throw new Error("no results");
        // Với item chưa có giá (Not Available), thử fetch trang chi tiết
        var missing = Object.keys(result.map).filter(function (k) { return result.map[k].price <= 0 && result.map[k].url; });
        if (!missing.length) return result;
        return Promise.all(missing.map(function (k) {
          return tcgRepublicDetailPrice(result.map[k].url).then(function (p) {
            if (p > 0) {
              result.map[k].price = p;
              result.all.forEach(function (item) { if (item.url === result.map[k].url) item.price = p; });
            }
          });
        })).then(function () { return result; });
      });
  }
  // cardName tùy chọn: dùng để fallback search theo tên khi code không tìm thấy
  function tcgRepublicSearch(code, cardName) {
    return _tcgRepFetch(code)
      .catch(function () {
        // TCG Republic chỉ có thẻ Nhật: thử chuyển EN→JP để lấy ảnh foil
        var jpCode = code.replace(/-EN(\d)/i, "-JP$1");
        if (jpCode !== code) return _tcgRepFetch(jpCode);
        throw new Error("no EN→JP");
      })
      .catch(function () {
        // JP code cũng không có (numbering khác): thử search theo tên + set abbr
        if (!cardName) return { map: {}, all: [] };
        var abbr = code.split("-")[0]; // MVP1
        var jpAbbr = abbr; // set abbreviation thường giống nhau giữa EN & JP
        return _tcgRepNameSearch(cardName, jpAbbr);
      })
      .catch(function () { return { map: {}, all: [] }; });
  }
  // Search TCG Republic bằng tên thẻ, lọc kết quả theo set abbreviation
  function _tcgRepNameSearch(name, setAbbr) {
    var q = name + " " + setAbbr;
    var target = TCGREP_SEARCH + "?q=" + encodeURIComponent(q) + "&Category=34";
    return fetchWithTimeout(TCGREP_PROXY + encodeURIComponent(target), 15000)
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function (data) {
        var html = data && data.contents ? data.contents : "";
        if (!html || html.length < 500) throw new Error("empty");
        var parser = new DOMParser();
        var doc = parser.parseFromString(html, "text/html");
        var links = doc.querySelectorAll('a.thumbnail_card[href*="product_page_"]');
        var map = {}, all = [], seenPid = {};
        var abbrUp = setAbbr.toUpperCase();
        var nameUp = name.toUpperCase();
        links.forEach(function (a) {
          var alt = (a.querySelector("img") || {}).alt || "";
          var altUp = alt.toUpperCase();
          // Phải có cả tên thẻ VÀ set abbreviation trong alt
          if (altUp.indexOf(abbrUp) < 0 || altUp.indexOf(nameUp) < 0) return;
          // Tìm mã code trong alt (vd: MVP1-JP002)
          var codeMatch = alt.match(new RegExp(abbrUp + "-[A-Z]*\\d+", "i"));
          var matchedCode = codeMatch ? codeMatch[0] : "";
          // Rarity = phần sau code
          var rarity = "";
          if (matchedCode) {
            var idx = alt.indexOf(matchedCode);
            rarity = alt.substring(idx + matchedCode.length).trim();
          }
          if (!rarity) rarity = "Normal";
          var priceEl = a.querySelector(".price_with_unit_offscreen");
          var p = priceEl ? parseFloat(priceEl.textContent.replace(/[^0-9.]/g, "")) : 0;
          var href = a.getAttribute("href") || "";
          var fullUrl = href.startsWith("http") ? href : "https://tcgrepublic.com" + href;
          var pid = (href.match(/product_page_(\d+)/) || [])[1] || "";
          var imgEl = a.querySelector("img");
          var thumbSrc = imgEl ? (imgEl.getAttribute("src") || "") : "";
          if (thumbSrc && !thumbSrc.startsWith("http")) thumbSrc = "https://tcgrepublic.com" + thumbSrc;
          if (!map[rarity] || (p > 0 && (map[rarity].price <= 0 || p < map[rarity].price))) {
            map[rarity] = { price: p, url: fullUrl, label: rarity, thumb: thumbSrc };
          }
          var ukey = pid || thumbSrc || fullUrl;
          if (!seenPid[ukey]) { seenPid[ukey] = true; all.push({ price: p, url: fullUrl, label: rarity, thumb: thumbSrc, pid: pid }); }
        });
        if (!Object.keys(map).length) throw new Error("no name results");
        return { map: map, all: all };
      });
  }

  function jpPriceLinks(code) {
    var wrap = el("div", "jp-price-links");
    [["TCG Republic", "https://tcgrepublic.com/product/text_search.html?q=" + encodeURIComponent(code) + "&Category=34"],
     ["Yuyu-tei (遊々亭)", "https://yuyu-tei.jp/sell/ygo/s/search?search_word=" + encodeURIComponent(code)],
     ["Yahoo! Auctions JP", "https://auctions.yahoo.co.jp/search/search?p=" + encodeURIComponent(code)]].forEach(function (s) {
      var a = el("a", "btn ghost sm", "↗ Giá Nhật: " + s[0]); a.href = s[1]; a.target = "_blank"; a.rel = "noopener noreferrer"; wrap.appendChild(a);
    });
    return wrap;
  }

  // ---- Rarity matching helpers (shared by TCG & OCG foil merge) ----
  var RARITY_ALIAS = { "COMMON": "NORMAL", "NORMAL": "COMMON" };
  function normRarity(s) { return s.toUpperCase().replace(/['']/g, "").replace(/\s*RARE\s*/g, " ").replace(/\s+/g, " ").trim(); }
  function baseRarity(s) { return normRarity(s).replace(/\([^)]*\)/g, "").replace(/\s+/g, " ").trim(); }
  function matchRepPrice(repMap, rarity) {
    if (!rarity) return null;
    var rup = rarity.toUpperCase(), brup = baseRarity(rarity);
    for (var k in repMap) { if (k.toUpperCase() === rup) return repMap[k]; }
    var baseHit = null, baseHitLen = 9999;
    for (var k2 in repMap) { if (baseRarity(k2) === brup && k2.length < baseHitLen) { baseHit = repMap[k2]; baseHitLen = k2.length; } }
    if (baseHit) return baseHit;
    var best = null, bestLen = 0;
    for (var k3 in repMap) { var bk = baseRarity(k3); if (bk.indexOf(brup) >= 0 || brup.indexOf(bk) >= 0) { if (bk.length > bestLen) { best = repMap[k3]; bestLen = bk.length; } } }
    if (best) return best;
    var alias = RARITY_ALIAS[brup];
    if (alias) { for (var k4 in repMap) { if (baseRarity(k4) === alias) return repMap[k4]; } }
    return null;
  }

  function renderDetail(c, matchCode, extra) {
    addHistory(mode, $("q").value || c.name, c.name);
    var body = $("searchBody"); body.innerHTML = "";
    var back = el("button", "btn ghost sm back-btn", "‹ Quay lại");
    back.addEventListener("click", function () { if (currentResults.length) renderResults(currentResults); else { body.innerHTML = ""; body.appendChild(hintCenter("Tra cứu thẻ mới ở trên.")); } });
    body.appendChild(back);
    if (extra && extra.codeNote) { var cn = el("div", "note back-btn"); cn.innerHTML = "🔎 " + escapeHtml(extra.codeNote); body.appendChild(cn); }
    var imgId = (c.card_images && c.card_images[0] && c.card_images[0].id) || c.id;
    var top = el("div", "detail-top");
    var img = el("img"); img.id = "detailImg"; img.src = IMG_FULL + imgId + ".jpg"; img.alt = c.name; img.onerror = function () { this.src = IMG + imgId + ".jpg"; this.onerror = function () { this.classList.add("img-hidden"); }; }; imgFade(img);
    img.setAttribute("data-default", IMG_FULL + imgId + ".jpg");
    img.addEventListener("click", function () { openLightbox(this.getAttribute("data-full") || this.src, c.name); });
    var info = el("div", "detail-info"); info.appendChild(el("h2", null, c.name));
    var sl = el("div", "stat-line");
    if (extra && extra.jpName) addStat(sl, "Tên Nhật", extra.jpName);
    addStat(sl, "Loại", c.humanReadableCardType || c.type);
    if (c.attribute) addStat(sl, "Hệ", c.attribute); if (c.race) addStat(sl, "Tộc", c.race);
    if (c.level != null) addStat(sl, "Level", c.level); if (c.atk != null) addStat(sl, "ATK", c.atk); if (c.def != null) addStat(sl, "DEF", c.def);
    info.appendChild(sl);
    if (c.archetype) { var ar = el("div", "stat-line"); addStat(ar, "Archetype", c.archetype); info.appendChild(ar); }
    if (c.desc) {
      info.appendChild(el("div", "desc", c.desc));
      var viToggle = el("button", "btn ghost sm back-btn");
      var VI_ICON = '<svg class="vi-icon" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2"><path d="m5 8 6 6M4 14l6-6 2-3M2 5h12M7 2h1m14 20-5-10-5 10m2-4h6"/></svg>';
      function setBtn(open) { viToggle.innerHTML = VI_ICON + (open ? "Ẩn bản dịch" : "Dịch tiếng Việt"); }
      setBtn(false);
      var viBox = el("div", "desc vi-box"); viBox.hidden = true;
      var loaded = false, translating = false;
      viToggle.addEventListener("click", function () {
        if (!viBox.hidden) { viBox.hidden = true; setBtn(false); return; }   // đang mở -> đóng
        viBox.hidden = false; setBtn(true);                                   // mở
        if (loaded || translating) return;
        translating = true; viBox.innerHTML = '<span class="spin"></span> Đang dịch…';
        VI.translate(c.id, c.desc).then(function (res) {
          translating = false; viBox.innerHTML = "";
          if (res && res.vi) { loaded = true; var tag = el("span", "tag lang vi-tag", "VI · " + res.src); viBox.appendChild(tag); viBox.appendChild(document.createTextNode(res.vi)); }
          else { var b = el("button", "btn ghost sm", "Thử lại"); b.onclick = function () { viBox.hidden = true; viToggle.click(); }; viBox.appendChild(b); }
        }).catch(function () { translating = false; viBox.innerHTML = ""; var b = el("button", "btn ghost sm", "Thử lại"); b.onclick = function () { viBox.hidden = true; viToggle.click(); }; viBox.appendChild(b); });
      });
      info.appendChild(viToggle); info.appendChild(viBox);
    }
    top.appendChild(img); top.appendChild(info); body.appendChild(top);
    // Đã xóa: giá tham khảo trung bình + lịch sử giá xu hướng
    // Tra theo mã bộ: CHỈ hiện đúng mã đã tra (các mức foil của chính mã đó), không liệt kê bộ khác
    if (extra && extra.codeView) {
      var qcode = extra.codeView;
      var exact = (c.card_sets || []).filter(function (s) { return s.set_code === qcode; }).sort(byRarityRank);
      function foilRow(s) {
        var row = el("div", "set-row match");
        var left = el("div"); var sc = el("div", "sc"); sc.appendChild(withMono(s.set_code)); if (s.set_rarity) sc.appendChild(rarChip(s.set_rarity));
        left.appendChild(sc); if (s.set_name) left.appendChild(el("div", "sn", s.set_name));
        var price = el("div", "price tnum", priceText(s.set_price));
        var add = el("button", "add-btn", "+"); add.title = "Thêm vào bộ sưu tập";
        add.addEventListener("click", (function (ss) { return function () { openAddSheet(c, { set_code: qcode, set_name: ss.set_name, set_rarity: ss.set_rarity, set_price: ss.set_price }, imgId); }; })(s));
        row.appendChild(left); row.appendChild(price); row.appendChild(add); return row;
      }
      if (exact.length) {
        // mã TCG có trong dữ liệu: liệt kê foil + giá TCGPlayer + TCG Republic
        var enTitle = el("div", "sec-title", exact.length > 1 ? ("Mã " + qcode + " — " + exact.length + " loại foil của mã này, chọn loại bạn có") : ("Mã " + qcode + " — bấm + để thêm"));
        body.appendChild(enTitle);
        var elist = el("div", "sets");
        // Sắp xếp giá thấp → cao (ban đầu, trước khi có dữ liệu static)
        exact.sort(function (a, b) {
          var pa = Number(a.set_price) || 0, pb = Number(b.set_price) || 0;
          if (pa === 0 && pb === 0) return 0; if (pa === 0) return 1; if (pb === 0) return -1;
          return pa - pb;
        });
        exact.forEach(function (s) {
          var row = el("div", "set-row match foil-row");
          var left = el("div", "foil-left"); var sc = el("div", "sc"); sc.appendChild(withMono(s.set_code)); if (s.set_rarity) sc.appendChild(rarChip(s.set_rarity));
          left.appendChild(sc); if (s.set_name) left.appendChild(el("div", "sn", s.set_name));
          var tcpUrl = "https://www.tcgplayer.com/search/yugioh/product?q=" + encodeURIComponent(s.set_code);
          var priceDiv = el("div", "price tnum");
          if (Number(s.set_price) > 0) {
            var pa = el("a", "price-link"); pa.href = tcpUrl; pa.target = "_blank"; pa.rel = "noopener noreferrer";
            pa.textContent = money(s.set_price); pa.title = "Xem trên TCGPlayer";
            priceDiv.appendChild(pa);
          } else {
            var pa2 = el("a", "price-link muted"); pa2.href = tcpUrl; pa2.target = "_blank"; pa2.rel = "noopener noreferrer";
            pa2.textContent = "Xem giá"; pa2.title = "Xem trên TCGPlayer";
            priceDiv.appendChild(pa2);
          }
          var add = el("button", "add-btn", "+"); add.title = "Thêm vào bộ sưu tập";
          add.addEventListener("click", function () { openAddSheet(c, { set_code: qcode, set_name: s.set_name, set_rarity: s.set_rarity, set_price: s.set_price || 0 }, imgId); });
          row.appendChild(left); row.appendChild(priceDiv); row.appendChild(add); elist.appendChild(row);
        });
        body.appendChild(elist);
        var hasTcgP = exact.some(function (s) { return Number(s.set_price) > 0; });
        var enNote = el("p", "note"); enNote.innerHTML = '<span class="spin"></span> Đang tra giá…'; body.appendChild(enNote);
        Promise.all([tcgRepublicSearch(qcode, c.name), fetchTcgPrices(qcode)]).then(function (results) {
          var repResult = results[0] || { map: {}, all: [] };
          var repMap = repResult.map || {};
          var repAll = repResult.all || [];
          var tcgPriceData = results[1];
          var tcgEntries = getTcgPriceForCode(tcgPriceData, qcode); // [{r,m,l,id}] or null
          var hasRep = Object.keys(repMap).length > 0;
          var hasTcgStatic = tcgEntries && tcgEntries.length > 0;
          if (!hasRep && !hasTcgStatic && !hasTcgP) { enNote.innerHTML = "Bấm <b>Xem giá</b> để tra trên TCGPlayer."; return; }
          if (!hasRep && !hasTcgStatic) { enNote.innerHTML = "Giá tham khảo từ <b>TCGPlayer</b> (USD). Bấm giá để xem chi tiết."; return; }
          // Rebuild: gộp tất cả foil từ TCGPlayer static + YGOPRODeck + TCG Republic
          var allFoils = []; // [{rarity, tcg:{m,l,id,s}, rep:{price,url,thumb,label}, setName, sub}]
          var seenKey = {};
          // sub label map
          var subLabel = { "1st": "1st Edition", "Unl": "Unlimited", "Ltd": "Limited Ed." };
          // 1) Từ TCGPlayer static (mỗi printing riêng 1 dòng)
          if (tcgEntries) {
            tcgEntries.forEach(function (te) {
              var rar = te.r || "";
              var sub = te.s || "";
              var key = rar.toUpperCase() + "|" + sub;
              seenKey[key] = true;
              if (!sub) seenKey[rar.toUpperCase()] = true; // backward compat
              var rep = matchRepPrice(repMap, rar);
              if (rep && rep.label) seenKey[rep.label.toUpperCase()] = true;
              allFoils.push({ rarity: rar, tcg: te, rep: rep, setName: (exact[0] || {}).set_name || "", sub: sub });
            });
          }
          // 2) Từ YGOPRODeck (bổ sung foil chưa có)
          exact.forEach(function (s) {
            var rk = (s.set_rarity || "").toUpperCase();
            if (s.set_rarity && !seenKey[rk] && !seenKey[rk + "|"]) {
              seenKey[rk] = true;
              var rep = matchRepPrice(repMap, s.set_rarity);
              if (rep && rep.label) seenKey[rep.label.toUpperCase()] = true;
              allFoils.push({ rarity: s.set_rarity, tcg: null, rep: rep, setName: s.set_name || "", ygoPdPrice: Number(s.set_price) || 0, sub: "" });
            }
          });
          // 3) Từ TCG Republic (bổ sung foil còn thiếu)
          Object.keys(repMap).forEach(function (rk) {
            var lab = repMap[rk].label || rk;
            if (!seenKey[lab.toUpperCase()]) {
              seenKey[lab.toUpperCase()] = true;
              allFoils.push({ rarity: lab, tcg: null, rep: repMap[rk], setName: "", sub: "" });
            }
          });
          // Sắp xếp giá từ thấp → cao (foil không có giá xếp cuối)
          allFoils.sort(function (a, b) {
            var pa = (a.rep && a.rep.price > 0) ? a.rep.price : (a.tcg && a.tcg.m > 0) ? a.tcg.m : (a.ygoPdPrice || 0);
            var pb = (b.rep && b.rep.price > 0) ? b.rep.price : (b.tcg && b.tcg.m > 0) ? b.tcg.m : (b.ygoPdPrice || 0);
            if (pa === 0 && pb === 0) return 0;
            if (pa === 0) return 1;
            if (pb === 0) return -1;
            return pa - pb;
          });
          elist.innerHTML = "";
          // Cập nhật ảnh chính: TCG Republic foil > TCGPlayer product > YGOPRODeck
          var mainImg = $("detailImg");
          var firstFoilThumb = null;
          allFoils.forEach(function (f) { if (!firstFoilThumb && f.rep && f.rep.thumb) firstFoilThumb = f.rep.thumb; });
          if (mainImg && firstFoilThumb) {
            var bigUrl = firstFoilThumb.replace(".l2_thumbnail.jpg", "").replace("_thumbnail", "");
            swapMainImg(mainImg, firstFoilThumb, bigUrl, IMG_FULL + imgId + ".jpg", IMG + imgId + ".jpg");
          } else if (mainImg && !firstFoilThumb) {
            // Không có ảnh TCG Republic → dùng ảnh TCGPlayer product
            var firstTcgId = null;
            allFoils.forEach(function (f) { if (!firstTcgId && f.tcg && f.tcg.id) firstTcgId = f.tcg.id; });
            if (firstTcgId) {
              var tcgBig = TCGP_IMG + firstTcgId + ".jpg";
              mainImg.src = tcgBig; mainImg.setAttribute("data-full", tcgBig);
              mainImg.onerror = function () { this.src = IMG_FULL + imgId + ".jpg"; this.onerror = function () { this.src = IMG + imgId + ".jpg"; }; };
            }
          }
          allFoils.forEach(function (f) {
            var row = el("div", "set-row match foil-row");
            // Thumbnail: TCG Republic foil photo > TCGPlayer product image
            if (f.rep && f.rep.thumb) {
              var timg = el("img", "foil-thumb"); timg.src = f.rep.thumb; timg.alt = f.rarity;
              timg.title = "Bấm để xem ảnh foil"; imgFade(timg);
              var foilBig = f.rep.thumb.replace(".l2_thumbnail.jpg", "").replace("_thumbnail", "");
              timg.addEventListener("click", (function (big, rar) { return function () {
                if (mainImg) { mainImg.src = big; mainImg.setAttribute("data-full", big); mainImg.alt = rar; }
                openLightbox(big, rar);
              }; })(foilBig, f.rarity));
              row.appendChild(timg);
            } else if (f.tcg && f.tcg.id) {
              var timg2 = el("img", "foil-thumb"); timg2.src = TCGP_THUMB + f.tcg.id + "_200w.jpg"; timg2.alt = f.rarity;
              timg2.title = "Ảnh từ TCGPlayer"; imgFade(timg2);
              var tcgBig2 = TCGP_IMG + f.tcg.id + ".jpg";
              timg2.addEventListener("click", (function (big, rar) { return function () {
                if (mainImg) { mainImg.src = big; mainImg.setAttribute("data-full", big); mainImg.alt = rar; }
                openLightbox(big, rar);
              }; })(tcgBig2, f.rarity));
              row.appendChild(timg2);
            }
            var left = el("div", "foil-left"); var sc = el("div", "sc"); sc.appendChild(withMono(qcode)); if (f.rarity) sc.appendChild(rarChip(f.rarity));
            if (f.sub && subLabel[f.sub]) { var stag = el("span", "tag sub-tag", subLabel[f.sub]); sc.appendChild(stag); }
            left.appendChild(sc); if (f.setName) left.appendChild(el("div", "sn", f.setName));
            // Giá: TCG Republic → TCGPlayer static → YGOPRODeck → "Xem giá"
            var priceDiv = el("div", "price tnum");
            var bestPrice = 0;
            if (f.rep && f.rep.price > 0) {
              var pa = el("a", "price-link"); pa.href = f.rep.url; pa.target = "_blank"; pa.rel = "noopener noreferrer";
              pa.textContent = "$" + f.rep.price.toFixed(2); pa.title = "Xem trên TCG Republic";
              priceDiv.appendChild(pa); bestPrice = f.rep.price;
            } else if (f.tcg && f.tcg.m > 0) {
              var pa2 = el("a", "price-link"); pa2.href = "https://www.tcgplayer.com/product/" + f.tcg.id; pa2.target = "_blank"; pa2.rel = "noopener noreferrer";
              pa2.textContent = "$" + f.tcg.m.toFixed(2); pa2.title = "Xem trên TCGPlayer";
              priceDiv.appendChild(pa2); bestPrice = f.tcg.m;
            } else if (f.ygoPdPrice > 0) {
              var pa3 = el("a", "price-link"); pa3.href = "https://www.tcgplayer.com/search/yugioh/product?q=" + encodeURIComponent(qcode); pa3.target = "_blank"; pa3.rel = "noopener noreferrer";
              pa3.textContent = money(f.ygoPdPrice); pa3.title = "Xem trên TCGPlayer";
              priceDiv.appendChild(pa3); bestPrice = f.ygoPdPrice;
            } else {
              var pa4 = el("a", "price-link muted"); pa4.href = "https://www.tcgplayer.com/search/yugioh/product?q=" + encodeURIComponent(qcode); pa4.target = "_blank"; pa4.rel = "noopener noreferrer";
              pa4.textContent = "Xem giá"; pa4.title = "Xem trên TCGPlayer";
              priceDiv.appendChild(pa4);
            }
            var add = el("button", "add-btn", "+"); add.title = "Thêm vào bộ sưu tập";
            var foilThumb = (f.rep && f.rep.thumb) ? f.rep.thumb : (f.tcg && f.tcg.id) ? (TCGP_THUMB + f.tcg.id + "_200w.jpg") : null;
            add.addEventListener("click", (function (ff2, bp, ft) { return function () { openAddSheet(c, { set_code: qcode, set_name: ff2.setName, set_rarity: ff2.rarity, set_price: bp }, imgId, ft); }; })(f, bestPrice, foilThumb));
            row.appendChild(left); row.appendChild(priceDiv); row.appendChild(add); elist.appendChild(row);
          });
          // Thêm art khác từ TCG Republic chưa có trong allFoils (cùng rarity, khác ảnh)
          var shownThumbs = {};
          allFoils.forEach(function (f) { if (f.rep && f.rep.thumb) shownThumbs[f.rep.thumb] = true; });
          var extraArts = repAll.filter(function (item) { return item.thumb && !shownThumbs[item.thumb]; });
          extraArts.forEach(function (ea) {
            var row = el("div", "set-row match foil-row");
            var eaBig = ea.thumb.replace(".l2_thumbnail.jpg", "").replace("_thumbnail", "");
            var timg = el("img", "foil-thumb"); timg.src = ea.thumb; timg.alt = ea.label || ""; imgFade(timg);
            timg.title = "Art khác — bấm để xem";
            timg.addEventListener("click", (function (big, rar) { return function () {
              if (mainImg) { mainImg.src = big; mainImg.setAttribute("data-full", big); mainImg.alt = rar; }
              openLightbox(big, rar);
            }; })(eaBig, ea.label || ""));
            row.appendChild(timg);
            var left = el("div", "foil-left"); var sc = el("div", "sc"); sc.appendChild(withMono(qcode)); if (ea.label) sc.appendChild(rarChip(ea.label));
            sc.appendChild(el("span", "tag art-alt-tag", "Art khác"));
            left.appendChild(sc);
            var priceDiv = el("div", "price tnum");
            if (ea.price > 0) {
              var pa = el("a", "price-link"); pa.href = ea.url; pa.target = "_blank"; pa.rel = "noopener noreferrer";
              pa.textContent = "$" + ea.price.toFixed(2); priceDiv.appendChild(pa);
            } else if (ea.url) {
              var pa2 = el("a", "price-link muted"); pa2.href = ea.url; pa2.target = "_blank"; pa2.rel = "noopener noreferrer";
              pa2.textContent = "Xem giá"; priceDiv.appendChild(pa2);
            } else { priceDiv.textContent = "—"; }
            var add = el("button", "add-btn", "+"); add.title = "Thêm vào bộ sưu tập";
            add.addEventListener("click", (function (item) { return function () { openAddSheet(c, { set_code: qcode, set_name: "", set_rarity: item.label || "", set_price: item.price || 0 }, imgId, item.thumb || null); }; })(ea));
            row.appendChild(left); row.appendChild(priceDiv); row.appendChild(add); elist.appendChild(row);
          });
          var totalCount = allFoils.length + extraArts.length;
          var hasSub = allFoils.some(function (f) { return f.sub; });
          enTitle.textContent = totalCount > 1 ? ("Mã " + qcode + " — " + totalCount + " " + (hasSub ? "phiên bản" : "loại foil/art") + ", chọn đúng loại bạn có") : ("Mã " + qcode + " — bấm + để thêm");
          var hasRepPrice = Object.keys(repMap).some(function (k) { return repMap[k].price > 0; });
          enNote.innerHTML = hasRepPrice ? "Giá tham khảo từ <b>TCG Republic</b> & <b>TCGPlayer</b> (USD). Sắp xếp thấp → cao." : (hasTcgStatic ? "Giá từ <b>TCGPlayer</b> (USD)" + (hasSub ? " — hiện đủ phiên bản (1st Ed / Unlimited)." : ". Sắp xếp thấp → cao.") : "Giá từ <b>TCGPlayer</b>. Bấm giá để xem chi tiết.");
        });
      } else {
        // mã Nhật/ngôn ngữ khác: mỗi loại foil của mã đó là 1 dòng riêng để thêm đúng loại bạn có
        var titleEl = el("div", "sec-title", "Mã " + qcode + " — bấm + để thêm"); body.appendChild(titleEl);
        var listWrap = el("div", "sets"); listWrap.appendChild(foilRow({ set_code: qcode, set_name: "", set_rarity: "", set_price: 0 })); body.appendChild(listWrap);
        var jnote = el("p", "note"); jnote.innerHTML = '<span class="spin"></span> Đang tra các loại foil của bản ' + escapeHtml(qcode) + '…'; body.appendChild(jnote);
        // Chạy song song: lấy rarity từ Yugipedia + giá từ TCG Republic
        var pYugi = yugiPrintInfo(c.name, qcode);
        var pTcgRep = tcgRepublicSearch(qcode, c.name);
        Promise.all([pYugi, pTcgRep]).then(function (results) {
          var info = results[0], repResult = results[1] || { map: {}, all: [] };
          var repMap = repResult.map || {};
          listWrap.innerHTML = "";
          // Cập nhật ảnh chính thành ảnh foil đầu tiên (OCG)
          var jpMainImg = $("detailImg");
          var jpFirstThumb = null;
          (repResult.all || []).forEach(function (item) { if (!jpFirstThumb && item.thumb) jpFirstThumb = item.thumb; });
          if (jpMainImg && jpFirstThumb) {
            var jpBigFirst = jpFirstThumb.replace(".l2_thumbnail.jpg", "").replace("_thumbnail", "");
            swapMainImg(jpMainImg, jpFirstThumb, jpBigFirst, IMG_FULL + imgId + ".jpg", IMG + imgId + ".jpg");
          }
          function foilRowWithPrice(s, repInfo) {
            var row = el("div", "set-row match foil-row");
            // Ảnh foil từ TCG Republic
            if (repInfo && repInfo.thumb) {
              var timg = el("img", "foil-thumb"); timg.src = repInfo.thumb; timg.alt = s.set_rarity || "";
              timg.title = "Bấm để xem ảnh foil"; imgFade(timg);
              var jpBig = repInfo.thumb.replace(".l2_thumbnail.jpg", "").replace("_thumbnail", "");
              timg.addEventListener("click", (function (big, rar) { return function () {
                var mi = $("detailImg");
                if (mi) { mi.src = big; mi.setAttribute("data-full", big); mi.alt = rar; }
                openLightbox(big, rar);
              }; })(jpBig, s.set_rarity || ""));
              row.appendChild(timg);
            }
            var left = el("div", "foil-left"); var sc = el("div", "sc"); sc.appendChild(withMono(s.set_code)); if (s.set_rarity) sc.appendChild(rarChip(s.set_rarity));
            left.appendChild(sc); if (s.set_name) left.appendChild(el("div", "sn", s.set_name));
            // Giá từ TCG Republic
            var priceDiv;
            if (repInfo && repInfo.price > 0) {
              priceDiv = el("div", "price tnum");
              var pa = el("a", "price-link"); pa.href = repInfo.url; pa.target = "_blank"; pa.rel = "noopener noreferrer";
              pa.textContent = "$" + repInfo.price.toFixed(2);
              pa.title = "Xem trên TCG Republic";
              priceDiv.appendChild(pa);
            } else if (repInfo && repInfo.url) {
              priceDiv = el("div", "price tnum");
              var pa2 = el("a", "price-link muted"); pa2.href = repInfo.url; pa2.target = "_blank"; pa2.rel = "noopener noreferrer";
              pa2.textContent = "Xem giá";
              priceDiv.appendChild(pa2);
            } else {
              priceDiv = el("div", "price tnum", "—");
            }
            var add = el("button", "add-btn", "+"); add.title = "Thêm vào bộ sưu tập";
            add.addEventListener("click", (function (ss, rp) { return function () { openAddSheet(c, { set_code: qcode, set_name: ss.set_name, set_rarity: ss.set_rarity, set_price: rp && rp.price > 0 ? rp.price : 0 }, imgId, rp && rp.thumb ? rp.thumb : null); }; })(s, repInfo));
            row.appendChild(left); row.appendChild(priceDiv); row.appendChild(add); return row;
          }
          if (info && info.rarities.length) {
            var matchedRepKeys = {};
            info.rarities.forEach(function (rr) {
              var rep = matchRepPrice(repMap, rr);
              if (rep && rep.label) matchedRepKeys[rep.label] = true;
              listWrap.appendChild(foilRowWithPrice({ set_code: qcode, set_name: info.setName || "", set_rarity: rr, set_price: 0 }, rep));
            });
            // Thêm foil từ TCG Republic mà Yugipedia không có (VD: Over Flame Ver.)
            Object.keys(repMap).forEach(function (rk) {
              if (!matchedRepKeys[repMap[rk].label]) {
                listWrap.appendChild(foilRowWithPrice({ set_code: qcode, set_name: info.setName || "", set_rarity: repMap[rk].label, set_price: 0 }, repMap[rk]));
              }
            });
            var totalRows = listWrap.querySelectorAll(".set-row").length;
            titleEl.textContent = totalRows > 1 ? ("Mã " + qcode + " — " + totalRows + " loại foil, chọn đúng loại bạn có") : ("Mã " + qcode + " — bấm + để thêm");
            var hasPrice = Object.keys(repMap).some(function (k) { return repMap[k].price > 0; });
            jnote.innerHTML = (info.setName ? escapeHtml(info.setName) + ". " : "") + (hasPrice ? "Giá tham khảo từ <b>TCG Republic</b> (USD). Bấm giá để xem chi tiết." : "Chưa có giá trên TCG Republic cho bản này.");
          } else {
            // Không tìm rarity từ Yugipedia — thử dùng trực tiếp kết quả TCG Republic
            var repKeys = Object.keys(repMap);
            if (repKeys.length) {
              repKeys.forEach(function (rk) {
                listWrap.appendChild(foilRowWithPrice({ set_code: qcode, set_name: "", set_rarity: repMap[rk].label, set_price: 0 }, repMap[rk]));
              });
              titleEl.textContent = repKeys.length > 1 ? ("Mã " + qcode + " — " + repKeys.length + " loại foil, chọn đúng loại bạn có") : ("Mã " + qcode + " — bấm + để thêm");
              jnote.innerHTML = "Giá tham khảo từ <b>TCG Republic</b> (USD). Bấm giá để xem chi tiết.";
            } else {
              listWrap.appendChild(foilRow({ set_code: qcode, set_name: "", set_rarity: "", set_price: 0 }));
              jnote.textContent = "Chưa tra được rarity bản " + qcode + ". Dùng nút ⓘ Cách phân loại foil để tự xác định.";
            }
          }
        });
        body.appendChild(el("p", "note", "Giá bản Nhật — xem thêm ở nguồn Nhật uy tín (mở trang ngoài):"));
        body.appendChild(jpPriceLinks(qcode));
      }
      window.scrollTo(0, 0); return;
    }
    var sets = c.card_sets || [];
    body.appendChild(el("div", "sec-title", sets.length ? ("Rarity theo bộ (" + sets.length + ") — bấm + để thêm") : "Chưa có dữ liệu bộ phát hành"));
    if (sets.length) {
      var list = el("div", "sets"), matchRow = null;
      // Collect unique set abbreviations to fetch static prices
      var setAbbrs = {};
      sets.forEach(function (s) { var p = (s.set_code || "").split("-"); if (p[0]) setAbbrs[p[0].toUpperCase()] = 1; });
      // Sắp xếp giá thấp → cao
      sets.sort(function (a, b) {
        var pa = Number(a.set_price) || 0, pb = Number(b.set_price) || 0;
        if (pa === 0 && pb === 0) return 0; if (pa === 0) return 1; if (pb === 0) return -1;
        return pa - pb;
      });
      sets.forEach(function (s) {
        var row = el("div", "set-row"); if (matchCode && s.set_code === matchCode) { row.classList.add("match"); matchRow = row; }
        var left = el("div"); var sc = el("div", "sc"); sc.appendChild(withMono(s.set_code)); sc.appendChild(rarChip(s.set_rarity));
        left.appendChild(sc); left.appendChild(el("div", "sn", s.set_name || ""));
        var priceDiv = el("div", "price tnum");
        if (Number(s.set_price) > 0) {
          var pa = el("a", "price-link"); pa.href = "https://www.tcgplayer.com/search/yugioh/product?q=" + encodeURIComponent(s.set_code); pa.target = "_blank"; pa.rel = "noopener noreferrer";
          pa.textContent = money(s.set_price); pa.title = "Xem trên TCGPlayer";
          priceDiv.appendChild(pa);
        } else { priceDiv.textContent = "—"; }
        priceDiv.setAttribute("data-code", s.set_code); priceDiv.setAttribute("data-rar", s.set_rarity || "");
        var add = el("button", "add-btn", "+"); add.title = "Thêm vào bộ sưu tập"; add.addEventListener("click", function () { openAddSheet(c, s, imgId); });
        row.appendChild(left); row.appendChild(priceDiv); row.appendChild(add); list.appendChild(row);
      });
      body.appendChild(list);
      // Async: fill in missing prices from static TCGPlayer data
      var missingPrices = list.querySelectorAll('.price[data-code]');
      if (missingPrices.length) {
        var abbrKeys = Object.keys(setAbbrs);
        Promise.all(abbrKeys.map(function (a) { return fetchTcgPrices(a + "-X"); })).then(function () {
          missingPrices.forEach(function (pd) {
            if (pd.querySelector("a")) return; // already has price link
            var code = pd.getAttribute("data-code");
            var rar = (pd.getAttribute("data-rar") || "").toUpperCase();
            var abbr = code.split("-")[0].toUpperCase();
            var data = _tcgPriceCache[abbr];
            if (!data) return;
            var entries = data[code.toUpperCase()];
            if (!entries || !entries.length) return;
            var match = null;
            for (var i = 0; i < entries.length; i++) { if ((entries[i].r || "").toUpperCase() === rar) { match = entries[i]; break; } }
            if (!match) match = entries[0];
            if (match && match.m > 0) {
              pd.textContent = "";
              var a = el("a"); a.href = "https://www.tcgplayer.com/product/" + match.id; a.target = "_blank"; a.rel = "noopener noreferrer";
              a.className = "price-link"; a.textContent = "$" + match.m.toFixed(2); a.title = "Xem trên TCGPlayer";
              pd.appendChild(a);
            }
          });
        });
      }
      var hasTcgPrice = sets.some(function (s) { return Number(s.set_price) > 0; });
      if (hasTcgPrice) { var pnote = el("p", "note"); pnote.innerHTML = "Giá từ <b>TCGPlayer</b> (USD). Bấm giá để xem trên TCGPlayer."; body.appendChild(pnote); }
      if (matchRow) setTimeout(function () { matchRow.scrollIntoView({ block: "center", behavior: "smooth" }); }, 60);
    }
    window.scrollTo(0, 0);
  }
  function renderMiniDetail(hit) {
    var body = $("searchBody"); body.innerHTML = "";
    var back = el("button", "btn ghost sm back-btn", "‹ Quay lại"); back.addEventListener("click", function () { body.innerHTML = ""; body.appendChild(hintCenter("Tra cứu thẻ mới ở trên.")); });
    body.appendChild(back); body.appendChild(el("h2", null, hit.name));
    var sl = el("div", "stat-line"); addStat(sl, "Bộ", hit.set_name); body.appendChild(sl);
    var list = el("div", "sets"); var row = el("div", "set-row match");
    var left = el("div"); var sc = el("div", "sc"); sc.appendChild(withMono(hit.set_code)); sc.appendChild(rarChip(hit.set_rarity)); left.appendChild(sc);
    var price = el("div", "price tnum", priceText(hit.set_price));
    var add = el("button", "add-btn", "+"); add.addEventListener("click", function () { openAddSheet({ id: hit.id, name: hit.name, card_images: [{ id: hit.id }] }, { set_code: hit.set_code, set_name: hit.set_name, set_rarity: hit.set_rarity, set_price: hit.set_price }, hit.id); });
    row.appendChild(left); row.appendChild(price); row.appendChild(add); list.appendChild(row); body.appendChild(list); window.scrollTo(0, 0);
  }

  // ============ SHEET (add/edit) ============
  var overlay = null;
  function closeSheet() { if (overlay) { overlay.classList.remove("show"); var o = overlay; overlay = null; setTimeout(function () { if (o && o.parentNode) o.parentNode.removeChild(o); }, 180); } }
  function buildSheet() { var ov = el("div", "overlay"); ov.addEventListener("click", function (e) { if (e.target === ov) closeSheet(); }); var sheet = el("div", "sheet"); ov.appendChild(sheet); document.body.appendChild(ov); requestAnimationFrame(function () { ov.classList.add("show"); }); overlay = ov; return sheet; }
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && overlay) closeSheet(); });
  function label(t) { return el("div", "fld-label", t); }
  function condSeg(sel) { var wrap = el("div", "cond-seg"), st = { c: sel || "NM" }; CONDS.forEach(function (cd) { var b = el("button"); b.setAttribute("aria-pressed", cd.c === st.c ? "true" : "false"); b.innerHTML = cd.c + "<small>×" + cd.f.toFixed(2) + "</small>"; b.addEventListener("click", function () { st.c = cd.c; Array.prototype.forEach.call(wrap.children, function (x) { x.setAttribute("aria-pressed", "false"); }); b.setAttribute("aria-pressed", "true"); wrap._onchange && wrap._onchange(); }); wrap.appendChild(b); }); wrap.get = function () { return st.c; }; return wrap; }
  function langSelect(sel) { var s = el("select", "lang-sel"); LANGS.forEach(function (l) { var o = el("option", null, l.name); o.value = l.c; if (l.c === (sel || "EN")) o.selected = true; s.appendChild(o); }); return s; }
  function qtyStepper(init) { var wrap = el("div", "qty-stepper"), st = { q: Math.max(1, init || 1) }; var mi = el("button", "qb", "−"), val = el("span", "qv tnum", String(st.q)), pl = el("button", "qb", "+"); mi.addEventListener("click", function () { if (st.q > 1) { st.q--; val.textContent = st.q; wrap._onchange && wrap._onchange(); } }); pl.addEventListener("click", function () { st.q++; val.textContent = st.q; wrap._onchange && wrap._onchange(); }); wrap.appendChild(mi); wrap.appendChild(val); wrap.appendChild(pl); wrap.get = function () { return st.q; }; return wrap; }
  function openAddSheet(card, set, imgId, thumb) {
    var sheet = buildSheet(); var base = Number(set.set_price) || 0;
    var head = el("div", "sheet-head"); var img = el("img"); img.src = thumb || (IMG + (imgId || card.id) + ".jpg"); img.alt = card.name; img.onerror = function () { this.src = IMG + (imgId || card.id) + ".jpg"; this.onerror = function () { this.classList.add("img-hidden"); }; };
    var hinfo = el("div"); hinfo.appendChild(el("div", "sh-nm", card.name)); var hs = el("div", "sh-sub"); hs.appendChild(withMono(set.set_code)); if (set.set_rarity) hs.appendChild(rarChip(set.set_rarity)); if (base > 0) hs.appendChild(el("span", "ci-code tnum", money(base) + " (NM)")); hinfo.appendChild(hs);
    head.appendChild(img); head.appendChild(hinfo); sheet.appendChild(head);
    var cb = el("div"); cb.appendChild(label("Tình trạng")); var cs = condSeg(Learn.top("cond", "NM")); cb.appendChild(cs); sheet.appendChild(cb);
    var lb = el("div"); lb.appendChild(label("Ngôn ngữ / phiên bản")); var ls = langSelect(/-JP/i.test(set.set_code) ? "JP" : Learn.top("lang", "EN")); lb.appendChild(ls); sheet.appendChild(lb);
    var qb = el("div"); qb.appendChild(label("Số lượng")); var qs = qtyStepper(1); qb.appendChild(qs); sheet.appendChild(qb);
    var preview = el("div", "price-preview"); sheet.appendChild(preview);
    function refresh() { var f = condFactor(cs.get()), q = qs.get(), u = base * f; preview.innerHTML = base > 0 ? "Giá ước tính: <b>" + money(u) + "</b>/lá × " + q + " = <b>" + money(u * q) + "</b>" : "Giá: chưa có dữ liệu"; }
    cs._onchange = refresh; qs._onchange = refresh; refresh();
    var foot = el("div", "sheet-foot"); var cancel = el("button", "btn ghost", "Hủy"); cancel.addEventListener("click", closeSheet);
    var ok = el("button", "btn", "Thêm vào BST");
    ok.addEventListener("click", function () { Learn.bump("cond", cs.get()); Learn.bump("lang", ls.value); var item = { cardId: (card.card_images && card.card_images[0] && card.card_images[0].id) || card.id || 0, name: card.name, setCode: set.set_code || "", setName: set.set_name || "", rarity: set.set_rarity || "", price: base, condition: cs.get(), lang: ls.value }; if (thumb) item.thumb = thumb; Store.add(item, qs.get()); closeSheet(); toast("Đã thêm " + qs.get() + "× " + card.name); });
    foot.appendChild(cancel); foot.appendChild(ok); sheet.appendChild(foot);
  }
  function openEditSheet(it) {
    var sheet = buildSheet();
    var head = el("div", "sheet-head"); var img = el("img"); img.src = it.thumb || (IMG + it.cardId + ".jpg"); img.alt = it.name; img.onerror = function () { if (it.thumb) { this.src = IMG + it.cardId + ".jpg"; this.onerror = function () { this.classList.add("img-hidden"); }; } else { this.classList.add("img-hidden"); } };
    var hinfo = el("div"); hinfo.appendChild(el("div", "sh-nm", it.name)); var hs = el("div", "sh-sub"); hs.appendChild(withMono(it.setCode)); if (it.rarity) hs.appendChild(rarChip(it.rarity)); hinfo.appendChild(hs);
    head.appendChild(img); head.appendChild(hinfo); sheet.appendChild(head);
    var cb = el("div"); cb.appendChild(label("Tình trạng")); var cs = condSeg(it.condition); cb.appendChild(cs); sheet.appendChild(cb);
    var lb = el("div"); lb.appendChild(label("Ngôn ngữ / phiên bản")); var ls = langSelect(it.lang); lb.appendChild(ls); sheet.appendChild(lb);
    var qb = el("div"); qb.appendChild(label("Số lượng")); var qs = qtyStepper(it.qty); qb.appendChild(qs); sheet.appendChild(qb);
    var foot = el("div", "sheet-foot"); var del = el("button", "btn ghost btn-danger", "Xóa"); del.addEventListener("click", function () { Store.remove(it.key); closeSheet(); toast("Đã xóa"); });
    var ok = el("button", "btn", "Lưu"); ok.addEventListener("click", function () { Store.edit(it.key, cs.get(), ls.value, qs.get()); closeSheet(); toast("Đã cập nhật"); });
    foot.appendChild(del); foot.appendChild(ok); sheet.appendChild(foot);
  }

  // ============ COLLECTION ============
  function renderAuthRow() {
    var row = $("authRow"); if (!cloudConfigured() || !Store.cloudReady) { row.hidden = true; return; } row.hidden = false; row.innerHTML = ""; row.className = "auth-row";
    if (Store.user) { var who = el("div", "auth-who"); who.innerHTML = '<div class="auth-label">Đã đăng nhập</div><div class="auth-email">' + escapeHtml(Store.user.email || "") + "</div>"; var out = el("button", "btn ghost sm", "Đăng xuất"); out.addEventListener("click", function () { Store.signOut(); }); row.appendChild(who); row.appendChild(out); }
    else {
      row.classList.add("auth-form");
      var ef = el("label", "field auth-field"); var em = el("input"); em.type = "email"; em.placeholder = "Email"; em.autocomplete = "email"; ef.appendChild(em);
      var pf = el("label", "field auth-field"); var pw = el("input"); pw.type = "password"; pw.placeholder = "Mật khẩu (≥ 6 ký tự)"; pw.autocomplete = "current-password"; pf.appendChild(pw);
      var go = el("button", "btn auth-go-btn", "Đăng nhập / Tạo tài khoản");
      function doLogin() {
        var e = (em.value || "").trim(), p = pw.value || "";
        if (!/.+@.+\..+/.test(e)) { toast("Nhập email hợp lệ"); return; }
        if (p.length < 6) { toast("Mật khẩu ít nhất 6 ký tự"); return; }
        go.disabled = true; go.textContent = "Đang đăng nhập…";
        Store.signInPassword(e, p).then(function () { toast("Đăng nhập thành công"); }).catch(function (err) { go.disabled = false; go.textContent = "Đăng nhập / Tạo tài khoản"; toast(err && err.msg ? err.msg : "Không đăng nhập được, thử lại"); });
      }
      go.addEventListener("click", doLogin);
      pw.addEventListener("keydown", function (ev) { if (ev.key === "Enter") doLogin(); });
      row.appendChild(ef); row.appendChild(pf); row.appendChild(go);
      row.appendChild(el("p", "note", "Lần đầu: nhập email + mật khẩu tự chọn để tạo tài khoản. Lần sau mở app tự đăng nhập. Dùng cùng email+mật khẩu trên máy khác để đồng bộ."));
    }
  }
  function updateSyncBadge() { var b = $("syncBadge"); b.className = "sync-badge"; var txt = b.querySelector(".txt"); if (!Store.loaded) { txt.textContent = "Đang tải…"; return; } if (Store.mode === "cloud") { b.classList.add("on"); txt.textContent = "Đồng bộ theo tài khoản — tự cập nhật giữa các máy"; } else if (cloudConfigured()) { b.classList.add("local"); txt.textContent = "Lưu trên máy này — đăng nhập để đồng bộ"; } else { b.classList.add("local"); txt.textContent = "Lưu trên máy này"; } }
  function stats() {
    var total = 0, value = 0, byRarity = {}, byCond = {}, byLang = {}, topCards = [];
    Store.list().forEach(function (it) {
      total += it.qty;
      var unitVal = (Number(it.price) || 0) * condFactor(it.condition);
      value += it.qty * unitVal;
      // By rarity
      var r = it.rarity || "Unknown";
      byRarity[r] = (byRarity[r] || 0) + it.qty;
      // By condition
      var c = it.condition || "NM";
      byCond[c] = (byCond[c] || 0) + it.qty;
      // By language
      var l = it.lang || "EN";
      byLang[l] = (byLang[l] || 0) + it.qty;
      // Top cards by value
      if (unitVal > 0) topCards.push({ name: it.name, setCode: it.setCode, rarity: it.rarity, value: unitVal, qty: it.qty });
    });
    topCards.sort(function (a, b) { return b.value - a.value; });
    return { unique: Store.list().length, total: total, value: value, byRarity: byRarity, byCond: byCond, byLang: byLang, topCards: topCards.slice(0, 5), avgValue: total > 0 ? value / total : 0 };
  }
  // ── Sort state ──
  var _colSort = "name";
  var _batchMode = false;
  var _batchSelected = new Set();
  (function initSort() {
    try { var s = localStorage.getItem("ygo_col_sort"); if (s) _colSort = s; } catch (e) {}
    var seg = $("sortSeg"); if (!seg) return;
    Array.prototype.forEach.call(seg.querySelectorAll("button"), function (b) {
      b.setAttribute("aria-pressed", b.getAttribute("data-sort") === _colSort ? "true" : "false");
      b.addEventListener("click", function () {
        _colSort = b.getAttribute("data-sort");
        try { localStorage.setItem("ygo_col_sort", _colSort); } catch (e) {}
        Array.prototype.forEach.call(seg.querySelectorAll("button"), function (x) { x.setAttribute("aria-pressed", "false"); });
        b.setAttribute("aria-pressed", "true");
        renderCollection();
      });
    });
  })();

  // ── Stats toggle ──
  var _statsOpen = false;
  (function initStatsToggle() {
    try { _statsOpen = localStorage.getItem("ygo_stats_open") === "1"; } catch (e) {}
    var btn = $("statsToggle"); if (!btn) return;
    if (_statsOpen) { btn.classList.add("open"); var d = $("statsDetail"); if (d) d.classList.add("open"); }
    btn.addEventListener("click", function () {
      _statsOpen = !_statsOpen;
      btn.classList.toggle("open", _statsOpen);
      var d = $("statsDetail"); if (d) d.classList.toggle("open", _statsOpen);
      try { localStorage.setItem("ygo_stats_open", _statsOpen ? "1" : "0"); } catch (e) {}
      if (_statsOpen) renderDetailedStats();
    });
  })();

  function renderDetailedStats() {
    var container = $("statsDetail"); if (!container) return;
    var st = stats();
    if (st.total === 0) { container.innerHTML = '<p class="hint center">Thêm thẻ vào bộ sưu tập để xem thống kê.</p>'; return; }
    container.innerHTML = "";

    // Helper: bar chart section
    function barSection(title, icon, data, maxVal, colorClass) {
      var sec = el("div", "stats-section");
      var t = el("div", "stats-section-title"); t.innerHTML = icon + " " + title; sec.appendChild(t);
      // Sort by count desc
      var keys = Object.keys(data).sort(function (a, b) { return data[b] - data[a]; });
      keys.forEach(function (k) {
        var row = el("div", "stats-bar-row");
        var lbl = el("div", "stats-bar-label", k);
        var track = el("div", "stats-bar-track");
        var fill = el("div", "stats-bar-fill");
        var pct = Math.max(1, Math.round(data[k] / maxVal * 100));
        fill.style.width = pct + "%";
        fill.className = "stats-bar-fill " + (typeof colorClass === "function" ? colorClass(k) : colorClass);
        track.appendChild(fill);
        var cnt = el("div", "stats-bar-count", String(data[k]));
        row.appendChild(lbl); row.appendChild(track); row.appendChild(cnt);
        sec.appendChild(row);
      });
      return sec;
    }

    // Rarity color mapping
    function rarColorClass(r) {
      var u = (r || "").toUpperCase();
      if (u.indexOf("SECRET") >= 0) return "rar-secret";
      if (u.indexOf("ULTRA") >= 0) return "rar-ultra";
      if (u.indexOf("SUPER") >= 0) return "rar-super";
      if (u.indexOf("RARE") >= 0 && u.indexOf("ULTRA") < 0 && u.indexOf("SUPER") < 0 && u.indexOf("SECRET") < 0) return "rar-rare";
      if (u.indexOf("COMMON") >= 0) return "rar-common";
      return "rar-other";
    }
    function condColorClass(c) { return "cond-" + (c || "nm").toLowerCase(); }

    // 1. Rarity breakdown
    var maxRar = 0; for (var rk in st.byRarity) { if (st.byRarity[rk] > maxRar) maxRar = st.byRarity[rk]; }
    container.appendChild(barSection("Phân bố Rarity", '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>', st.byRarity, maxRar, rarColorClass));

    // 2. Condition breakdown
    var maxCond = 0; for (var ck in st.byCond) { if (st.byCond[ck] > maxCond) maxCond = st.byCond[ck]; }
    container.appendChild(barSection("Tình trạng", '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>', st.byCond, maxCond, condColorClass));

    // 3. Language breakdown
    var maxLang = 0; for (var lk in st.byLang) { if (st.byLang[lk] > maxLang) maxLang = st.byLang[lk]; }
    container.appendChild(barSection("Ngôn ngữ", '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>', st.byLang, maxLang, "lang"));

    // 4. Top valuable cards
    if (st.topCards.length) {
      var sec = el("div", "stats-section");
      var t = el("div", "stats-section-title"); t.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5C7 4 9 7 12 7s5-3 7.5-3a2.5 2.5 0 0 1 0 5H18"/><path d="M18 9v10a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V9"/><path d="M12 3v4"/></svg> Thẻ giá trị nhất'; sec.appendChild(t);
      var list = el("div", "top-cards");
      st.topCards.forEach(function (tc, i) {
        var row = el("div", "top-card-row");
        var rank = el("span", "top-card-rank" + (i < 3 ? " r" + (i + 1) : ""), "#" + (i + 1));
        var name = el("span", "top-card-name", tc.name + (tc.setCode ? " (" + tc.setCode + ")" : ""));
        var price = el("span", "top-card-price", money(tc.value) + (tc.qty > 1 ? " ×" + tc.qty : ""));
        row.appendChild(rank); row.appendChild(name); row.appendChild(price);
        list.appendChild(row);
      });
      sec.appendChild(list);
      container.appendChild(sec);
    }

    // 5. Summary stats row
    var sumSec = el("div", "stats-section");
    var sumTitle = el("div", "stats-section-title"); sumTitle.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg> Tổng quan'; sumSec.appendChild(sumTitle);
    var sumGrid = el("div", "stats-grid stats-grid-sm");
    var avgCard = el("div", "stat-card"); avgCard.innerHTML = '<div class="k">Giá TB/lá</div><div class="v v-sm tnum">' + money(st.avgValue) + '</div>'; sumGrid.appendChild(avgCard);
    var rarCount = el("div", "stat-card"); rarCount.innerHTML = '<div class="k">Loại rarity</div><div class="v v-sm tnum">' + Object.keys(st.byRarity).length + '</div>'; sumGrid.appendChild(rarCount);
    var langCount = el("div", "stat-card"); langCount.innerHTML = '<div class="k">Ngôn ngữ</div><div class="v v-sm tnum">' + Object.keys(st.byLang).length + '</div>'; sumGrid.appendChild(langCount);
    sumSec.appendChild(sumGrid);
    container.appendChild(sumSec);
  }

  function renderCollection() {
    updateSyncBadge(); renderAuthRow();
    var st = stats(); $("s-unique").textContent = st.unique; $("s-total").textContent = st.total; $("s-value").textContent = money(st.value);
    $("valueNote").textContent = "Giá ước tính = giá thị trường (bản NM) × hệ số tình trạng (NM 1.00 · LP 0.85 · MP 0.70 · HP 0.55 · DMG 0.40). Chỉ để tham khảo.";
    if (_statsOpen) renderDetailedStats();
    var filter = ($("colFilter").value || "").trim().toLowerCase(); var body = $("collectionBody"); body.innerHTML = "";
    var all = Store.list().sort(function (a, b) {
      if (_colSort === "value") {
        var va = (Number(a.price) || 0) * condFactor(a.condition), vb = (Number(b.price) || 0) * condFactor(b.condition);
        if (va !== vb) return vb - va;
        return a.name.localeCompare(b.name);
      }
      if (_colSort === "recent") {
        var ta = a.addedAt || 0, tb = b.addedAt || 0;
        if (ta !== tb) return tb - ta;
        return a.name.localeCompare(b.name);
      }
      return a.name.localeCompare(b.name) || a.setCode.localeCompare(b.setCode);
    });
    if (!Store.loaded) { body.appendChild(el("p", "hint center", "Đang tải bộ sưu tập…")); return; }
    if (!all.length) { body.appendChild(hintCenter("Bộ sưu tập trống. Vào tab Tra cứu, mở một thẻ và bấm + ở bản bạn sở hữu.")); return; }
    var items = all.filter(function (it) { return !filter || (it.name + " " + it.setCode + " " + it.rarity + " " + it.condition + " " + it.lang).toLowerCase().indexOf(filter) >= 0; });
    if (!items.length) { body.appendChild(hintCenter("Không có lá nào khớp bộ lọc.")); return; }
    var wrap = el("div", "results");
    // Batch bar nếu đang ở chế độ chọn xóa
    if (_batchMode) {
      var bar = el("div", "batch-bar");
      var cnt = el("span", "batch-count", _batchSelected.size + " đã chọn");
      var delAll = el("button", "btn danger sm", "Xóa đã chọn"); delAll.disabled = !_batchSelected.size;
      var cancel = el("button", "btn ghost sm", "Hủy");
      delAll.addEventListener("click", function () {
        if (!_batchSelected.size) return;
        var n = _batchSelected.size;
        if (!confirm("Xóa " + n + " lá bài đã chọn?")) return;
        _batchSelected.forEach(function (key) { Store.remove(key); });
        _batchSelected.clear(); _batchMode = false; $("batchDelBtn").textContent = "Chọn xóa";
      });
      cancel.addEventListener("click", function () { _batchSelected.clear(); _batchMode = false; $("batchDelBtn").textContent = "Chọn xóa"; renderCollection(); });
      var allKeys = items.map(function (it) { return it.key; });
      var allSelected = allKeys.length > 0 && allKeys.every(function (k) { return _batchSelected.has(k); });
      var selAll = el("button", "btn ghost sm", allSelected ? "Bỏ chọn tất cả" : "Chọn tất cả");
      selAll.addEventListener("click", function () {
        if (allSelected) { _batchSelected.clear(); } else { allKeys.forEach(function (k) { _batchSelected.add(k); }); }
        renderCollection();
      });
      bar.appendChild(cnt); bar.appendChild(selAll); bar.appendChild(delAll); bar.appendChild(cancel);
      body.appendChild(bar);
    }
    items.forEach(function (it) {
      var row = el("div", "col-item" + (_batchMode ? " selectable" : "") + (_batchSelected.has(it.key) ? " selected" : ""));
      // Checkbox cho batch mode
      if (_batchMode) {
        var chk = el("span", "ci-check"); chk.textContent = _batchSelected.has(it.key) ? "✓" : "";
        row.appendChild(chk);
      }
      var img = el("img"); img.loading = "lazy"; img.alt = it.name; img.setAttribute("data-key", it.key); img.src = it.thumb || (IMG + it.cardId + ".jpg"); img.onerror = function () { if (it.thumb) { this.src = IMG + it.cardId + ".jpg"; this.onerror = function () { this.classList.add("img-hidden"); }; } else { this.classList.add("img-hidden"); } };
      var main = el("button", "ci-main"); main.title = _batchMode ? "Chọn" : "Sửa"; main.appendChild(el("div", "ci-nm", it.name));
      var sub = el("div", "ci-sub"); if (it.setCode) sub.appendChild(el("span", "ci-code mono", it.setCode)); if (it.rarity) sub.appendChild(rarChip(it.rarity)); sub.appendChild(condChip(it.condition)); sub.appendChild(langChip(it.lang));
      var unit = (Number(it.price) || 0) * condFactor(it.condition); if (unit > 0) sub.appendChild(el("span", "ci-code tnum", money(unit)));
      main.appendChild(sub);
      if (_batchMode) {
        row.addEventListener("click", function () {
          if (_batchSelected.has(it.key)) _batchSelected.delete(it.key); else _batchSelected.add(it.key);
          renderCollection();
        });
      } else {
        main.addEventListener("click", function () { openEditSheet(it); });
      }
      var right = el("div", "ci-right");
      if (!_batchMode) {
        var minus = el("button", "qty-btn", "−"); minus.setAttribute("aria-label", "Giảm"); var qty = el("span", "qty tnum", String(it.qty)); var plus = el("button", "qty-btn", "+"); plus.setAttribute("aria-label", "Tăng");
        minus.addEventListener("click", function () { Store.setQty(it.key, it.qty - 1); }); plus.addEventListener("click", function () { Store.setQty(it.key, it.qty + 1); });
        var del = el("button", "del-btn"); del.setAttribute("aria-label", "Xóa"); del.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m2 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/></svg>';
        del.addEventListener("click", function () {
          var cf = el("div", "del-confirm");
          cf.appendChild(el("span", "dc-label", "Xóa?"));
          var yes = el("button", "dc-yes", "Xóa"); var no = el("button", "dc-no", "Hủy");
          yes.addEventListener("click", function () { Store.remove(it.key); });
          no.addEventListener("click", function () { cf.remove(); minus.style.display = ""; qty.style.display = ""; plus.style.display = ""; del.style.display = ""; });
          cf.appendChild(yes); cf.appendChild(no);
          minus.style.display = "none"; qty.style.display = "none"; plus.style.display = "none"; del.style.display = "none";
          right.appendChild(cf);
        });
        right.appendChild(minus); right.appendChild(qty); right.appendChild(plus); right.appendChild(del);
      }
      row.appendChild(img); row.appendChild(main); row.appendChild(right); wrap.appendChild(row);
    });
    body.appendChild(wrap);
    // Auto-fetch ảnh foil cho thẻ chưa có thumb
    var needThumb = items.filter(function (it) { return !it.thumb && it.setCode; });
    if (needThumb.length) {
      // Nhóm theo setCode để mỗi mã chỉ fetch 1 lần
      var byCode = {};
      needThumb.forEach(function (it) { if (!byCode[it.setCode]) byCode[it.setCode] = []; byCode[it.setCode].push(it); });
      var codes = Object.keys(byCode);
      var idx = 0;
      function fetchNext() {
        if (idx >= codes.length) return;
        var code = codes[idx++];
        tcgRepublicSearch(code).then(function (repResult) {
          var repMap = repResult.map || {};
          if (!Object.keys(repMap).length) return;
          function findThumb(rarity) {
            if (!rarity) return null;
            var rup = rarity.toUpperCase(), brup = baseRarity(rarity);
            for (var k in repMap) { if (k.toUpperCase() === rup && repMap[k].thumb) return repMap[k].thumb; }
            for (var k2 in repMap) { if (baseRarity(k2) === brup && repMap[k2].thumb) return repMap[k2].thumb; }
            var alias = RARITY_ALIAS[brup];
            if (alias) { for (var k3 in repMap) { if (baseRarity(k3) === alias && repMap[k3].thumb) return repMap[k3].thumb; } }
            // Fallback: lấy ảnh đầu tiên có thumb
            for (var k4 in repMap) { if (repMap[k4].thumb) return repMap[k4].thumb; }
            return null;
          }
          byCode[code].forEach(function (it) {
            var t = findThumb(it.rarity);
            if (t) {
              Store.updateThumb(it.key, t);
              // Cập nhật ảnh trên UI ngay (chỉ đúng thẻ theo key)
              var im = document.querySelector('.col-item img[data-key="' + CSS.escape(it.key) + '"]');
              if (im) im.src = t;
            }
          });
        }).catch(function () {
          // Lỗi 1 mã không ảnh hưởng các mã khác
        }).then(function () {
          // Delay 200ms giữa các request để không quá tải proxy
          setTimeout(fetchNext, 200);
        });
      }
      fetchNext();
    }
  }
  var _colFilterTimer = 0;
  $("colFilter").addEventListener("input", function () { clearTimeout(_colFilterTimer); _colFilterTimer = setTimeout(renderCollection, 180); });
  $("exportBtn").addEventListener("click", function () {
    var list = Store.list(); if (!list.length) { toast("Chưa có gì để xuất"); return; }
    var rows = [["Ten the", "Ma bo", "Bo", "Rarity", "Tinh trang", "Ngon ngu", "So luong", "Gia NM (USD)", "He so", "Gia uoc tinh/la", "Thanh tien"]];
    list.forEach(function (it) { var f = condFactor(it.condition), u = (it.price || 0) * f; rows.push([it.name, it.setCode, it.setName, it.rarity, it.condition, it.lang, it.qty, (it.price || 0).toFixed(2), f.toFixed(2), u.toFixed(2), (u * it.qty).toFixed(2)]); });
    showCsv(rows.map(function (r) { return r.map(csvCell).join(","); }).join("\n"));
  });
  $("batchDelBtn").addEventListener("click", function () {
    _batchMode = !_batchMode; _batchSelected.clear();
    this.textContent = _batchMode ? "Thoát chọn" : "Chọn xóa";
    renderCollection();
  });
  function csvCell(v) { v = String(v == null ? "" : v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
  function showCsv(csv) {
    var body = $("collectionBody"); var box = el("div", "csv-box");
    var ta = el("textarea", "csv"); ta.value = csv; ta.readOnly = true; var btns = el("div", "csv-btns");
    var copy = el("button", "btn sm", "Sao chép"); var close = el("button", "btn ghost sm", "Đóng");
    copy.addEventListener("click", function () { if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(csv).then(function () { toast("Đã sao chép CSV"); }).catch(function () { ta.select(); }); else { ta.select(); } });
    close.addEventListener("click", renderCollection); btns.appendChild(copy); btns.appendChild(close);
    box.appendChild(el("div", "sec-title", "CSV bộ sưu tập — dán vào Excel / Google Sheets")); box.appendChild(ta); box.appendChild(btns);
    body.insertBefore(box, body.firstChild); ta.focus();
  }

  // ============ SCAN (OCR eng + jpn) ============
  var tessPromise = null;
  function ensureTesseract() { if (!tessPromise) tessPromise = loadScript(TESS_CDN).then(function () { return window.Tesseract; }); return tessPromise; }
  function recognize(dataUrl, lang) { return ensureTesseract().then(function (T) { if (!T) throw 0; return T.recognize(dataUrl, lang); }); }
  $("shotBtn").addEventListener("click", function () { $("camInput").click(); });
  $("pickBtn").addEventListener("click", function () { $("fileInput").click(); });
  $("camInput").addEventListener("change", function () { handleImage(this.files && this.files[0]); this.value = ""; });
  $("fileInput").addEventListener("change", function () { handleImage(this.files && this.files[0]); this.value = ""; });
  function setScanStatus(m, err) { var s = $("scanStatus"); s.textContent = m || ""; s.className = "scan-status" + (err ? " err" : ""); }
  // Cắt + tiền xử lý (xám hóa + kéo giãn tương phản) để OCR rõ hơn, nhất là số nhỏ
  function prep(imgEl, box, scale) {
    var W = imgEl.naturalWidth, H = imgEl.naturalHeight;
    var sx = W * box[0], sy = H * box[1], sw = W * (box[2] - box[0]), sh = H * (box[3] - box[1]);
    scale = scale || Math.min(3, 1400 / Math.max(1, sw));
    var cv = document.createElement("canvas"); cv.width = Math.max(1, Math.round(sw * scale)); cv.height = Math.max(1, Math.round(sh * scale));
    var ctx = cv.getContext("2d"); ctx.drawImage(imgEl, sx, sy, sw, sh, 0, 0, cv.width, cv.height);
    try {
      var im = ctx.getImageData(0, 0, cv.width, cv.height), d = im.data, min = 255, max = 0, i, g;
      for (i = 0; i < d.length; i += 4) { g = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114; d[i] = d[i + 1] = d[i + 2] = g; if (g < min) min = g; if (g > max) max = g; }
      var rng = Math.max(1, max - min);
      for (i = 0; i < d.length; i += 4) { var v = (d[i] - min) / rng * 255; d[i] = d[i + 1] = d[i + 2] = v; }
      ctx.putImageData(im, 0, 0);
    } catch (e) {}
    return cv.toDataURL("image/png");
  }
  function parsePass(txt) { var s = (txt || "").replace(/[^0-9]/g, ""); var m = s.match(/\d{8}/); return m ? m[0] : ""; }
  function handleImage(file) {
    if (!file) return; var url = URL.createObjectURL(file); var pv = $("scanPreview"); pv.src = url; pv.hidden = false; $("ocrBox").hidden = true;
    setScanStatus("⏳ Đang đọc mã bộ / tên từ ảnh…");
    var probe = new Image(); probe.onload = function () { runOCR(probe); }; probe.onerror = function () { manualFallback("Không mở được ảnh. Gõ tên/mã bạn thấy:"); }; probe.src = url;
  }
  function parseCode(txt) {
    var t = (txt || "").toUpperCase().replace(/[^A-Z0-9\- ]/g, " ").replace(/\s+/g, " ").trim();
    // tiền tố (2-5) + gạch HOẶC khoảng trắng + hậu tố (vùng + số); chuẩn hóa về dạng có gạch
    var m = t.match(/([A-Z0-9]{2,5})[-\s]([A-Z]{1,3}\d{1,3})/) || t.match(/([A-Z0-9]{2,5})[-\s](\d{1,4})/);
    return m ? (m[1] + "-" + m[2]) : "";
  }
  function clean(t) { return (t || "").replace(/[^A-Za-z0-9 '\-.,:!?&/]/g, " ").replace(/\s+/g, " ").trim(); }
  function cleanJP(t) { return (t || "").replace(/[\s]/g, "").replace(/[^぀-ヿ㐀-䶿一-鿿ｦ-ﾟA-Za-z0-9]/g, ""); }
  // Quy trình nhận diện ảnh:
  //  1) Số nhận dạng 8 chữ số (góc trái dưới) -> id (giống nhau mọi ngôn ngữ) — ƯU TIÊN.
  //  2) Mã bộ (góc phải dưới) -> đúng bản in.
  //  3) Tên thẻ (trên cùng, Anh/Nhật) -> tra mờ.
  function runOCR(imgEl) {
    setScanStatus("⏳ Đang đọc số nhận dạng trên thẻ…");
    var passCrop = prep(imgEl, [0.02, 0.895, 0.46, 0.998], 3);   // 8 số góc trái dưới
    var codeCrop = prep(imgEl, [0.50, 0.885, 1.0, 0.995], 2.6);  // mã bộ góc phải dưới
    Promise.all([
      recognize(passCrop, "eng").then(function (r) { return parsePass(r && r.data && r.data.text); }).catch(function () { return ""; }),
      recognize(codeCrop, "eng").then(function (r) { return parseCode(r && r.data && r.data.text); }).catch(function () { return ""; })
    ]).then(function (res) {
      var pass = res[0], code = res[1];
      if (pass) {
        setScanStatus("⏳ Đã đọc số " + pass + ", đang tra…");
        cardById(pass).then(function (card) {
          if (card) {
            setScanStatus("✓ Nhận diện: " + card.name + (code ? " · " + code : ""));
            $("ocrText").value = card.name; $("ocrBox").hidden = false;
            currentResults = []; setMode("name"); showTab("p-search");
            renderDetail(card, null, code ? { codeView: code } : null);   // có mã -> hiện các foil của mã đó; không có -> danh sách đầy đủ
            return;
          }
          if (code) { fallbackCode(code); return; }
          nameOCR(imgEl);
        });
        return;
      }
      if (code) { fallbackCode(code); return; }
      nameOCR(imgEl);
    }).catch(function () { manualFallback("Không tải được bộ nhận dạng (cần mạng lần đầu). Gõ tên/mã bạn thấy:"); });
  }
  function fallbackCode(code) { setScanStatus("✓ Đọc được mã: " + code); $("ocrText").value = code; $("ocrBox").hidden = false; runScan("code", code); }
  var lastScanRaw = "";   // tên thô OCR vừa đọc, để học khi bạn sửa lại
  function applyOcrName(x) { lastScanRaw = x; var f = Learn.ocrFixGet(x); return f || x; }  // áp dụng sửa lỗi đã học
  function nameOCR(imgEl) {
    setScanStatus("⏳ Không rõ số/mã — đang đọc tên (tải bộ tiếng Nhật lần đầu)…");
    var nameCrop = prep(imgEl, [0.04, 0.03, 0.82, 0.135], 2.2);
    recognize(nameCrop, "jpn+eng").then(function (r2) {
      var raw = r2 && r2.data && r2.data.text || "";
      if (hasJapanese(raw)) { var jp = cleanJP(raw); if (jp.length >= 2) { var fx = applyOcrName(jp); setScanStatus("✓ Đọc được (Nhật): " + fx); $("ocrText").value = fx; $("ocrBox").hidden = false; runScan("name", fx); return; } }
      var en = clean(raw); if (en.length >= 3) { var fe = applyOcrName(en); setScanStatus("✓ Đọc được: " + fe); $("ocrText").value = fe; $("ocrBox").hidden = false; runScan("name", fe); return; }
      manualFallback("Đọc chưa rõ. Gõ tên (Anh/Nhật) hoặc mã bộ rồi bấm Tra cứu:");
    }).catch(function () { manualFallback("Không đọc được. Gõ tên hoặc mã bạn thấy:"); });
  }
  function manualFallback(msg) { setScanStatus(msg, true); $("ocrText").value = ""; $("ocrBox").hidden = false; $("ocrText").focus(); }
  function runScan(m, value) { setMode(m); $("q").value = value; showTab("p-search"); doSearch(value); }
  $("ocrSearch").addEventListener("click", function () { var v = $("ocrText").value.trim(); if (v.length < 2) { toast("Nhập tên/mã thẻ"); return; } var isCode = /^[A-Za-z0-9]{2,5}-[A-Za-z]{0,3}\d{1,3}$/.test(v); if (!isCode && lastScanRaw && v !== lastScanRaw) { Learn.ocrFixSet(lastScanRaw, v); lastScanRaw = v; toast("Đã ghi nhớ sửa tên này cho lần sau"); } runScan(isCode ? "code" : "name", v); });
  $("ocrText").addEventListener("keydown", function (e) { if (e.key === "Enter") $("ocrSearch").click(); });

  // ============ INIT ============
  $("foilGuideBtn").addEventListener("click", openFoilGuide);
  $("settingsBtn").addEventListener("click", openSettings);
  $("forceUpdateBtn").addEventListener("click", function () {
    if (!confirm("Xóa cache cũ và tải bản mới nhất?")) return;
    Promise.all([
      navigator.serviceWorker ? navigator.serviceWorker.getRegistrations().then(function (regs) { return Promise.all(regs.map(function (r) { return r.unregister(); })); }) : Promise.resolve(),
      caches.keys().then(function (ks) { return Promise.all(ks.map(function (k) { return caches.delete(k); })); })
    ]).then(function () { location.reload(true); }).catch(function () { location.reload(true); });
  });
  Store.onChange(function () { if (!$("p-collection").hidden) renderCollection(); updateSyncBadge(); });
  Store.init();
  // Khôi phục đúng tab + nội dung tra cứu khi refresh (không nhảy về trang đầu)
  (function restoreView() {
    var tab = "p-search";
    try { var t = localStorage.getItem("ygo_tab"); if (["p-search", "p-collection"].indexOf(t) >= 0) tab = t; } catch (e) {}
    var lq = null; try { lq = JSON.parse(localStorage.getItem("ygo_lastq") || "null"); } catch (e) {}
    if (lq && lq.q) { setMode(lq.mode === "code" ? "code" : "name"); $("q").value = lq.q; }
    showTab(tab);
    if (tab === "p-search" && lq && lq.q) doSearch(lq.q);
  })();
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("sw.js").then(function (reg) {
        setInterval(function () { reg.update(); }, 600000);
        // Khi có SW mới sẵn sàng → hiện nút cập nhật
        function onNewSW(sw) {
          sw.addEventListener("statechange", function () {
            if (sw.state === "installed" && navigator.serviceWorker.controller) {
              var bar = el("div", "update-bar");
              bar.textContent = "Có bản cập nhật — bấm để làm mới";
              bar.addEventListener("click", function () { location.reload(); });
              document.body.appendChild(bar);
            }
          });
        }
        if (reg.waiting) onNewSW(reg.waiting);
        reg.addEventListener("updatefound", function () { if (reg.installing) onNewSW(reg.installing); });
      }).catch(function () {});
    });
  }

  // ============ TỰ ĐỘNG CẬP NHẬT MÃ BÀI MỚI + ẢNH + FOIL ============
  (function autoUpdate() {
    if (!navigator.onLine) return;
    var AU_KEY = "ygo_auto_update", AU_INTERVAL = 6 * 3600 * 1000; // 6 giờ
    var last = 0; try { last = Number(localStorage.getItem(AU_KEY)) || 0; } catch (e) {}
    if (Date.now() - last < AU_INTERVAL) return;

    // 1) Lấy danh sách bộ mới nhất từ YGOPRODeck (background)
    var newSetsFound = [];
    fetch("https://db.ygoprodeck.com/api/v7/cardsets.php")
      .then(function (r) { if (!r.ok) throw 0; return r.json(); })
      .then(function (sets) {
        if (!sets || !sets.length) return;
        // So sánh với danh sách đã biết
        var known = {}; try { var k = JSON.parse(localStorage.getItem("ygo_known_sets") || "{}"); known = k; } catch (e) {}
        var knownCount = Object.keys(known).length;
        var updated = {};
        sets.forEach(function (s) {
          var code = (s.set_code || "").toUpperCase();
          if (code) updated[code] = { name: s.set_name || "", date: s.tcg_date || s.set_date || "", num: s.num_of_cards || 0 };
        });
        // Tìm bộ mới (chỉ khi đã có dữ liệu cũ để so sánh)
        if (knownCount > 0) {
          for (var c in updated) {
            if (!known[c]) newSetsFound.push({ code: c, name: updated[c].name, date: updated[c].date });
          }
          // Hiện thông báo nếu có bộ mới
          if (newSetsFound.length > 0 && newSetsFound.length <= 20) {
            var names = newSetsFound.slice(0, 5).map(function (s) { return s.name || s.code; });
            var msg = "🆕 " + newSetsFound.length + " bộ mới: " + names.join(", ") + (newSetsFound.length > 5 ? "…" : "");
            setTimeout(function () { toast(msg); }, 2000);
          }
        }
        // Lưu danh sách hiện tại
        try { localStorage.setItem("ygo_known_sets", JSON.stringify(updated)); } catch (e) {}

        // 2) Pre-cache ảnh thẻ trong bộ sưu tập (nền)
        try {
          var coll = JSON.parse(localStorage.getItem(LS_LOCAL) || "[]");
          var imgIds = [];
          (Array.isArray(coll) ? coll : []).forEach(function (it) {
            if (it && it.cardId) imgIds.push(it.cardId);
          });
          // Chỉ cache tối đa 30 ảnh mỗi lần
          var toCache = imgIds.slice(0, 30);
          if (toCache.length && window.caches) {
            caches.keys().then(function (ks) { var cn = ""; for (var ki = 0; ki < ks.length; ki++) { if (ks[ki].indexOf("ygo-pwa-") === 0) { cn = ks[ki]; break; } } if (!cn) return; return caches.open(cn); }).then(function (cache) {
              if (!cache) return;
              toCache.forEach(function (id) {
                var url = IMG + id + ".jpg";
                cache.match(url).then(function (hit) {
                  if (!hit) fetch(url, { mode: "cors" }).then(function (res) { if (res.ok) cache.put(url, res); }).catch(function () {});
                });
              });
            }).catch(function () {});
          }
        } catch (e) {}

        // 3) Cập nhật foil/rarity mới cho các thẻ trong bộ sưu tập
        try {
          var coll2 = JSON.parse(localStorage.getItem(LS_LOCAL) || "[]");
          var codes = {}; // {abbr: true}
          (Array.isArray(coll2) ? coll2 : []).forEach(function (it2) {
            var sc2 = it2 && it2.setCode;
            if (sc2) { var ab = sc2.split("-")[0].toUpperCase(); codes[ab] = true; }
          });
          // Làm mới cache giá/foil cho các bộ trong bộ sưu tập (stale-while-revalidate trong SW xử lý)
          var abbrs = Object.keys(codes);
          abbrs.slice(0, 10).forEach(function (ab) {
            fetch("./prices/" + ab.replace("/", "-") + ".json", { cache: "no-cache" }).catch(function () {});
          });
        } catch (e) {}

        // Đánh dấu đã cập nhật
        try { localStorage.setItem(AU_KEY, String(Date.now())); } catch (e) {}
      })
      .catch(function () {}); // Lỗi mạng thì thôi, lần sau thử lại
  })();

  // ============ OFFLINE INDICATOR ============
  function updateOnline() { var bar = $("offlineBar"); if (bar) { navigator.onLine ? bar.classList.remove("show") : bar.classList.add("show"); } }
  window.addEventListener("online", updateOnline);
  window.addEventListener("offline", updateOnline);
  updateOnline();
})();
