/**
 * ============================================================================
 * ARTUR POS - F&B ENTERPRISE ADD-ONS MODULE (FULL EDITION)
 * Terintegrasi penuh dengan index.html (switchTab, cart, appState, Supabase)
 * Mencakup:
 * 1. Denah Meja (Kosong, Terisi, Minta Bill), Transfer Meja, Merge Table & Split Bill
 * 2. Setup Upload Foto Menu (Auto-Compress), Deskripsi, Varian & Add-On Modifier (BOM)
 * 3. Self-Order QR Meja Bergambar + Tombol Panggil Pelayan / Minta Bill Real-time
 * 4. Kitchen Display System (KDS) Web + Live Timer + Standalone Tablet Mode
 * ============================================================================
 */

(function () {
  "use strict";

  const fnbState = {
    initialized: false,
    tables: [],
    openBills: [],
    kdsOrders: [],
    activeArea: "SEMUA",
    selectedTableId: null,
    activeBillIdForPos: null,
    splitPartialContext: null, // { parentBillId, selectedItems: [{ idx, qty }] }
    kdsFilterStatus: "ACTIVE", // ACTIVE | SELESAI
    kdsStationFilter: "ALL", // ALL | KITCHEN | BAR | PASTRY
    qrCart: [],
    qrActiveCategory: "SEMUA",
    qrSearchQuery: "",
    selectedMemberId: null,
    redeemPointsUsed: 0,
    realtimeChannel: null,
    kdsTimerInterval: null
  };

  // ==========================================================================
  // 1. INISIALISASI & DETEKSI MODE (KASIR / KDS TABLET / QR PELANGGAN)
  // ==========================================================================
  function initArturFnbModule() {
    if (fnbState.initialized) return;

    const params = new URLSearchParams(window.location.search);
    const kdsTenant = params.get("kds_tenant");
    const kdsStation = (params.get("station") || "ALL").toUpperCase();
    const orderTenant = params.get("order_tenant") || (params.get("mode") === "qr" ? params.get("tenant") : null);
    const tableParam = params.get("table");

    // Mode 1: Layar Tablet Dapur / Bar Mandiri (?kds_tenant=...&station=KITCHEN|BAR|PASTRY)
    if (kdsTenant) {
      fnbState.initialized = true;
      fnbState.kdsStationFilter = kdsStation;
      launchStandaloneKdsScreen(kdsTenant, kdsStation);
      return;
    }
      // Mode 2: Halaman Self-Order Pelanggan via QR Meja (?mode=qr&tenant=...&table=...)
    if (orderTenant && tableParam) {
      fnbState.initialized = true;
      ensureStandaloneModalFallback();
      launchCustomerQrOrderScreen(orderTenant, tableParam);
      return;
    }

    // Mode 3: Aplikasi Kasir Utama (tunggu hingga state & sidebar-nav siap)
    const bootTimer = setInterval(() => {
      const coreState = getCoreAppState();
      if (coreState && document.getElementById("sidebar-nav")) {
        clearInterval(bootTimer);
        fnbState.initialized = true;

        loadFnbLocalCache();
        seedDefaultTablesIfEmpty();
        ensureFnbAccountingCoa();
        ensureCrmLoyaltyStore();
        injectSidebarNavigation();
        hookCorePosFunctions();
        startPersistentDomWatcher();
        setupFnbSupabaseRealtime();
        pullFnbFromCloud();
        startKdsLiveTimer();
        startFnbBackgroundPolling();

        if (getActiveTabName() === "pos") {
          injectPosFnbActionBar();
        } else if (getActiveTabName() === "products") {
          injectMenuSetupButtonsToProducts();
        }
      }
    }, 250);
  }

  function ensureStandaloneModalFallback() {
    if (!document.getElementById("modal-backdrop")) {
      const bd = document.createElement("div");
      bd.id = "modal-backdrop";
      bd.className = "fixed inset-0 z-50 hidden bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5 overflow-y-auto";
      bd.innerHTML = `<div id="modal-box" class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl w-full max-w-2xl overflow-hidden my-auto"></div>`;
      document.body.appendChild(bd);
    }
    if (typeof window.openModal !== "function") {
      window.openModal = function (htmlContent, maxWidthClass = "max-w-lg") {
        const backdrop = document.getElementById("modal-backdrop");
        const box = document.getElementById("modal-box");
        if (!backdrop || !box) return;
        box.className = `bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl w-full ${maxWidthClass} overflow-hidden my-auto`;
        box.innerHTML = htmlContent;
        backdrop.classList.remove("hidden");
      };
    }
    if (typeof window.closeModal !== "function") {
      window.closeModal = function () {
        const backdrop = document.getElementById("modal-backdrop");
        if (backdrop) backdrop.classList.add("hidden");
      };
    }
  }

  function startFnbBackgroundPolling() {
    setInterval(() => {
      pullFnbFromCloud();
    }, 6000);
  }

  // ==========================================================================
  // 2B. ENGINE JURNAL AKUNTANSI STANDAR F&B & RITEL (PSAK / SAK EMKM)
  // ==========================================================================
  function ensureFnbAccountingCoa() {
    const st = getCoreAppState();
    if (!st) return;
    if (!Array.isArray(st.accounts)) st.accounts = [];
    if (!Array.isArray(st.journals)) st.journals = [];

    const requiredAccounts = [
      { code: "1101", name: "Kas Kasir / Laci Tunai", type: "ASSET", normalBalance: "DEBIT" },
      { code: "1102", name: "Bank / Piutang QRIS & EDC", type: "ASSET", normalBalance: "DEBIT" },
      { code: "1301", name: "Persediaan Barang Dagang & Bahan Baku", type: "ASSET", normalBalance: "DEBIT" },
      { code: "2101", name: "Utang Pajak Restoran (PB1 / PPN)", type: "LIABILITY", normalBalance: "CREDIT" },
      { code: "2102", name: "Utang Service Charge Karyawan", type: "LIABILITY", normalBalance: "CREDIT" },
      { code: "2105", name: "Utang Poin Loyalty Member", type: "LIABILITY", normalBalance: "CREDIT" },
      { code: "4101", name: "Pendapatan Penjualan F&B / Ritel", type: "REVENUE", normalBalance: "CREDIT" },
      { code: "4102", name: "Potongan & Diskon Penjualan", type: "REVENUE", normalBalance: "DEBIT" },
      { code: "5101", name: "Harga Pokok Penjualan (HPP / COGS)", type: "EXPENSE", normalBalance: "DEBIT" },
      { code: "5205", name: "Beban Food Waste, Spoilage & Void Dapur", type: "EXPENSE", normalBalance: "DEBIT" }
    ];

    let added = false;
    requiredAccounts.forEach((req) => {
      const exists = st.accounts.some(
        (a) => String(a.code) === req.code || String(a.name || "").toLowerCase() === req.name.toLowerCase()
      );
      if (!exists) {
        st.accounts.push({
          id: "ACC-" + req.code,
          code: req.code,
          name: req.name,
          type: req.type,
          balance: 0
        });
        added = true;
      }
    });

    if (added) {
      persistCoreStateToCloud();
    }
  }

  function postFnbAccountingJournal(tx) {
    const st = getCoreAppState();
    if (!tx || !st || !Array.isArray(st.journals)) return;

    const journalRef = "JRN-FNB-" + (tx.id || Date.now());
    if (st.journals.some((j) => j.ref === journalRef || j.txId === tx.id)) return;

    const grandTotal = Number(tx.total || tx.grandTotal || 0);
    const taxAmount = Number(tx.tax || tx.taxAmount || 0);
    const serviceAmount = Number(tx.service || tx.serviceAmount || 0);
    const discountAmount = Number(tx.discount || tx.discountAmount || 0);
    const netSales = Math.max(0, grandTotal - taxAmount - serviceAmount);

    const totalCogs = (tx.items || []).reduce((sum, it) => {
      return sum + Number(it.cost || 0) * Number(it.qty || 1);
    }, 0);

    const payMethod = String(tx.paymentMethod || "CASH").toUpperCase();
    const isCash = payMethod.includes("TUNAI") || payMethod === "CASH";

    const debitAssetCode = isCash ? "1101" : "1102";
    const debitAssetName = isCash ? "Kas Kasir / Laci Tunai" : "Bank / Piutang QRIS & EDC";

    const entries = [];

    if (grandTotal > 0) {
      entries.push({
        accountCode: debitAssetCode,
        accountName: debitAssetName,
        debit: grandTotal,
        credit: 0
      });
    }

    if (discountAmount > 0) {
      entries.push({
        accountCode: "4102",
        accountName: "Potongan & Diskon Penjualan",
        debit: discountAmount,
        credit: 0
      });
    }

    if (netSales + discountAmount > 0) {
      entries.push({
        accountCode: "4101",
        accountName: "Pendapatan Penjualan F&B / Ritel",
        debit: 0,
        credit: netSales + discountAmount
      });
    }

    if (taxAmount > 0) {
      entries.push({
        accountCode: "2101",
        accountName: "Utang Pajak Restoran (PB1 / PPN)",
        debit: 0,
        credit: taxAmount
      });
    }

    if (serviceAmount > 0) {
      entries.push({
        accountCode: "2102",
        accountName: "Utang Service Charge Karyawan",
        debit: 0,
        credit: serviceAmount
      });
    }

    if (totalCogs > 0) {
      entries.push({
        accountCode: "5101",
        accountName: "Harga Pokok Penjualan (HPP / COGS)",
        debit: totalCogs,
        credit: 0
      });
      entries.push({
        accountCode: "1301",
        accountName: "Persediaan Barang Dagang & Bahan Baku",
        debit: 0,
        credit: totalCogs
      });
    }

    if (entries.length >= 2) {
      st.journals.unshift({
        id: journalRef,
        ref: journalRef,
        txId: tx.id,
        date: tx.date || new Date().toISOString(),
        description: `Penjualan ${tx.invoice || tx.id} (${tx.customerName || "Tamu"}) - Auto Jurnal F&B`,
        entries: entries
      });

      persistCoreStateToCloud();
    }
  }

  // ==========================================================================
  // 2C. ENGINE CRM LOYALTY MEMBER, HARGA GROSIR BERTINGKAT & STRUK WHATSAPP
  // ==========================================================================
  function ensureCrmLoyaltyStore() {
    const st = getCoreAppState();
    if (!st) return;
    if (!Array.isArray(st.members)) {
      st.members = [
        {
          id: "MBR-001",
          name: "Pelanggan Umum VIP",
          phone: "081200000001",
          points: 25,
          totalSpent: 250000,
          tier: "SILVER",
          joinedAt: new Date().toISOString()
        }
      ];
    }
    if (!st.loyaltyConfig) {
      st.loyaltyConfig = {
        earnRateRp: 10000, // Setiap belanja Rp 10.000 dapat 1 poin
        pointValueRp: 500  // 1 poin bernilai diskon Rp 500
      };
    }
  }

  function normalizeWaPhone(rawPhone) {
    let digits = String(rawPhone || "").replace(/\D/g, "");
    if (!digits) return "";
    if (digits.startsWith("0")) {
      digits = "62" + digits.slice(1);
    } else if (digits.startsWith("8")) {
      digits = "62" + digits;
    }
    return digits;
  }

  function getWholesaleUnitPrice(product, qty) {
    if (!product) return 0;
    const basePrice = Number(product.price) || 0;
    const tiers = Array.isArray(product.wholesaleTiers) ? product.wholesaleTiers : [];
    if (!tiers.length) return basePrice;

    const sorted = [...tiers].sort((a, b) => Number(b.minQty || 0) - Number(a.minQty || 0));
    const matched = sorted.find((t) => Number(qty) >= Number(t.minQty || 1));
    return matched ? Number(matched.unitPrice) : basePrice;
  }

  function applyWholesalePricingToCart() {
    const st = getCoreAppState();
    const activeCart = getCoreCart();
    if (!st || !Array.isArray(st.products) || !Array.isArray(activeCart)) return false;

    let changed = false;
    const qtyByProduct = {};

    activeCart.forEach((item) => {
      const pid = item.productId || item.id;
      qtyByProduct[pid] = (qtyByProduct[pid] || 0) + Number(item.qty || 1);
    });

    activeCart.forEach((item) => {
      const pid = item.productId || item.id;
      const prod = st.products.find((p) => p.id === pid);
      if (!prod || !Array.isArray(prod.wholesaleTiers) || !prod.wholesaleTiers.length) return;

      const totalQtyForProd = qtyByProduct[pid] || Number(item.qty || 1);
      const extraModPrice = Array.isArray(item.selectedModifiers)
        ? item.selectedModifiers.reduce((s, m) => s + Number(m.extraPrice || 0), 0)
        : 0;

      const targetUnitPrice = getWholesaleUnitPrice(prod, totalQtyForProd) + extraModPrice;
      if (Number(item.price) !== targetUnitPrice) {
        item.price = targetUnitPrice;
        item.isWholesaleApplied = targetUnitPrice < Number(prod.price) + extraModPrice;
        changed = true;
      }
    });

    return changed;
  }

  function buildWhatsAppReceiptUrl(tx, memberObj, earnedPts, usedPts) {
    const st = getCoreAppState();
    const storeName = st?.config?.storeName || "ARTUR POS";
    const storeAddress = st?.config?.storeAddress || "";
    const phone = normalizeWaPhone(tx.customerPhone || memberObj?.phone || "");

    const itemsLines = (tx.items || [])
      .map((it) => {
        const lineTotal = Number(it.price || 0) * Number(it.qty || 1);
        return `• ${it.name} (${it.qty}x @ ${Number(it.price || 0).toLocaleString("id-ID")}) = *Rp ${lineTotal.toLocaleString("id-ID")}*`;
      })
      .join("\n");

    const lines = [
      `*STRUK DIGITAL — ${storeName.toUpperCase()}*`,
      storeAddress ? `_${storeAddress}_` : "",
      `--------------------------------`,
      `No. Nota : *${tx.invoice || tx.id}*`,
      `Tanggal  : ${new Date(tx.date || Date.now()).toLocaleString("id-ID")}`,
      `Pelanggan: ${tx.customerName || memberObj?.name || "Tamu"}`,
      `Metode   : ${tx.paymentMethod || "TUNAI"}`,
      `--------------------------------`,
      itemsLines,
      `--------------------------------`,
      Number(tx.discount || 0) > 0 ? `Diskon / Poin : -Rp ${Number(tx.discount).toLocaleString("id-ID")}` : "",
      Number(tx.service || 0) > 0 ? `Service       : Rp ${Number(tx.service).toLocaleString("id-ID")}` : "",
      Number(tx.tax || 0) > 0 ? `Pajak         : Rp ${Number(tx.tax).toLocaleString("id-ID")}` : "",
      `*TOTAL BAYAR  : Rp ${Number(tx.total || 0).toLocaleString("id-ID")}*`,
      memberObj
        ? `\n🎁 *Info Loyalty Member (${memberObj.name}):*\nPoin Dipakai: -${usedPts} pts | Poin Didapat: +${earnedPts} pts\nSaldo Poin Saat Ini: *${memberObj.points} Poin*`
        : "",
      `\nTerima kasih telah berbelanja! 🙏`
    ].filter(Boolean);

    const textEncoded = encodeURIComponent(lines.join("\n"));
    return phone ? `https://wa.me/${phone}?text=${textEncoded}` : `https://wa.me/?text=${textEncoded}`;
  }

  function showWhatsAppReceiptQuickModal(tx, memberObj, earnedPts, usedPts) {
    const waUrl = buildWhatsAppReceiptUrl(tx, memberObj, earnedPts, usedPts);
    const defaultPhone = tx.customerPhone || memberObj?.phone || "";

    openModal(
      `
      <div class="p-6 space-y-4 text-xs">
        <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
          <div class="flex items-center gap-2.5">
            <div class="w-10 h-10 rounded-xl bg-emerald-500/20 text-emerald-500 flex items-center justify-center text-lg font-black">💬</div>
            <div>
              <h3 class="text-base font-extrabold">Transaksi Berhasil! Kirim Struk WhatsApp</h3>
              <p class="text-[11px] text-slate-400">Nota ${escapeHtml(tx.invoice || tx.id)} • Total ${formatRp(tx.total || 0)}</p>
            </div>
          </div>
          <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">✕</button>
        </div>

        ${
          memberObj
            ? `<div class="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-between">
                <div>
                  <div class="font-extrabold text-amber-700 dark:text-amber-300">Member: ${escapeHtml(memberObj.name)} (${escapeHtml(memberObj.tier || "MEMBER")})</div>
                  <div class="text-[11px] text-slate-500">Poin didapat: <b>+${earnedPts}</b> • Dipakai: <b>-${usedPts}</b></div>
                </div>
                <div class="text-right">
                  <span class="text-[10px] text-slate-400 block">Saldo Poin</span>
                  <span class="text-sm font-black text-amber-500">${memberObj.points} Pts</span>
                </div>
              </div>`
            : ""
        }

        <div class="space-y-2">
          <label class="block font-bold">Nomor WhatsApp Pelanggan (Contoh: 081234567890)</label>
          <input type="tel" id="wa-receipt-phone-input" value="${escapeHtml(defaultPhone)}" placeholder="08xxxxxxxxxx (kosongkan untuk pilih kontak di WA)" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono font-bold text-sm" />
        </div>

        <div class="flex justify-end gap-2 pt-2">
          <button type="button" onclick="closeModal()" class="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 font-bold">Tutup</button>
          <a id="btn-send-wa-receipt-link" href="${waUrl}" target="_blank" onclick="setTimeout(closeModal, 300)" class="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold shadow-lg inline-flex items-center gap-2">
            <span>Kirim Struk ke WhatsApp ↗</span>
          </a>
        </div>
      </div>
    `,
      "max-w-md"
    );

    const phoneInp = document.getElementById("wa-receipt-phone-input");
    const linkBtn = document.getElementById("btn-send-wa-receipt-link");
    if (phoneInp && linkBtn) {
      phoneInp.oninput = () => {
        tx.customerPhone = phoneInp.value.trim();
        linkBtn.href = buildWhatsAppReceiptUrl(tx, memberObj, earnedPts, usedPts);
      };
    }
  }

  function processMemberLoyaltyOnCheckout(tx) {
    const st = getCoreAppState();
    if (!tx || !st || !Array.isArray(st.members)) return { memberObj: null, earnedPts: 0, usedPts: 0 };

    const memberObj = st.members.find((m) => m.id === fnbState.selectedMemberId);
    const earnRate = Number(st.loyaltyConfig?.earnRateRp || 10000);
    const pointVal = Number(st.loyaltyConfig?.pointValueRp || 500);

    let earnedPts = 0;
    let usedPts = Number(fnbState.redeemPointsUsed || 0);

    if (memberObj) {
      if (usedPts > 0) {
        usedPts = Math.min(usedPts, Number(memberObj.points || 0));
        const pointDiscountRp = usedPts * pointVal;
        tx.discount = Number(tx.discount || 0) + pointDiscountRp;
        tx.total = Math.max(0, Number(tx.total || 0) - pointDiscountRp);
        memberObj.points = Math.max(0, Number(memberObj.points || 0) - usedPts);
      }

      earnedPts = Math.floor(Number(tx.total || 0) / Math.max(1, earnRate));
      memberObj.points = Number(memberObj.points || 0) + earnedPts;
      memberObj.totalSpent = Number(memberObj.totalSpent || 0) + Number(tx.total || 0);

      if (memberObj.totalSpent >= 5000000) memberObj.tier = "PLATINUM";
      else if (memberObj.totalSpent >= 1500000) memberObj.tier = "GOLD";
      else memberObj.tier = "SILVER";

      tx.customerName = `${memberObj.name} (${memberObj.phone})`;
      tx.customerPhone = memberObj.phone;
      tx.memberId = memberObj.id;
      tx.pointsEarned = earnedPts;
      tx.pointsUsed = usedPts;

      persistCoreStateToCloud();
    }

    fnbState.selectedMemberId = null;
    fnbState.redeemPointsUsed = 0;

    return { memberObj, earnedPts, usedPts };
  }

  function getCoreAppState() {
    try {
      if (typeof appState !== "undefined" && appState) return appState;
    } catch (e) {}
    if (window.appState) return window.appState;
    try {
      const key = typeof STORAGE_KEY !== "undefined" ? STORAGE_KEY : "ARTUR_POS_ERP_STATE_V7";
      const raw = localStorage.getItem(key);
      if (raw) {
        window.appState = JSON.parse(raw);
        return window.appState;
      }
    } catch (e) {}
    return null;
  }

  function getCoreCart() {
    try {
      if (typeof cart !== "undefined" && Array.isArray(cart)) return cart;
    } catch (e) {}
    if (!Array.isArray(window.cart)) window.cart = [];
    return window.cart;
  }

  function setCoreCart(newItems) {
    try {
      if (typeof cart !== "undefined" && Array.isArray(cart)) {
        cart.length = 0;
        newItems.forEach((item) => cart.push(item));
        return;
      }
    } catch (e) {}
    window.cart = newItems;
  }

  function getActiveTabName() {
    try {
      if (typeof activeTab !== "undefined") return activeTab;
    } catch (e) {}
    return window.activeTab || "pos";
  }

  function navigatePosTab(tabId) {
    if (typeof window.switchTab === "function") {
      window.switchTab(tabId);
    } else if (typeof switchTab === "function") {
      switchTab(tabId);
    }
  }

  function rerenderPosScreen() {
    if (typeof window.renderCurrentModule === "function") {
      window.renderCurrentModule();
    } else if (typeof renderCurrentModule === "function") {
      renderCurrentModule();
    }
  }

  function getFnbTenantId() {
    try {
      if (typeof getTenantDocId === "function") return getTenantDocId();
    } catch (e) {}
    const st = getCoreAppState();
    const code = st?.license?.code || "DEFAULT_TENANT";
    return String(code).trim().toUpperCase();
  }

  function getSupaClient() {
    try {
      if (typeof supabaseClient !== "undefined" && supabaseClient) return supabaseClient;
    } catch (e) {}
    if (window.supabaseClient) return window.supabaseClient;

    const st = getCoreAppState();
    const url = st?.config?.supabaseUrl || (typeof DEFAULT_SUPABASE_URL !== "undefined" ? DEFAULT_SUPABASE_URL : "");
    const key = st?.config?.supabaseKey || (typeof DEFAULT_SUPABASE_KEY !== "undefined" ? DEFAULT_SUPABASE_KEY : "");
    if (window.supabase && url && key) {
      window.supabaseClient = window.supabase.createClient(url, key);
      return window.supabaseClient;
    }
    return null;
  }

  function persistCoreStateToCloud() {
    try {
      if (typeof saveStateLocal === "function") {
        saveStateLocal(true);
      } else if (typeof window.saveStateLocal === "function") {
        window.saveStateLocal(true);
      } else {
        const st = getCoreAppState();
        const key = typeof STORAGE_KEY !== "undefined" ? STORAGE_KEY : "ARTUR_POS_ERP_STATE_V7";
        if (st) localStorage.setItem(key, JSON.stringify(st));
      }
    } catch (e) {}
  }

  // ==========================================================================
  // 2. PENYIMPANAN LOKAL & SINKRONISASI SUPABASE REALTIME
  // ==========================================================================
  function getFnbStorageKey() {
    return "ARTUR_FNB_CACHE_" + getFnbTenantId();
  }

  function loadFnbLocalCache() {
    try {
      const raw = localStorage.getItem(getFnbStorageKey());
      if (raw) {
        const parsed = JSON.parse(raw);
        fnbState.tables = Array.isArray(parsed.tables) ? parsed.tables : [];
        fnbState.openBills = Array.isArray(parsed.openBills) ? parsed.openBills : [];
        fnbState.kdsOrders = Array.isArray(parsed.kdsOrders) ? parsed.kdsOrders : [];
      }
    } catch (e) {}
  }

  function saveFnbLocalCache() {
    try {
      localStorage.setItem(
        getFnbStorageKey(),
        JSON.stringify({
          tables: fnbState.tables,
          openBills: fnbState.openBills,
          kdsOrders: fnbState.kdsOrders,
          updatedAt: new Date().toISOString()
        })
      );
      updateSidebarBadges();
    } catch (e) {}
  }

  function seedDefaultTablesIfEmpty() {
    if (fnbState.tables.length > 0) return;
    const tenantId = getFnbTenantId();
    const defaults = [
      { number: "M-01", area: "Indoor AC", cap: 2 },
      { number: "M-02", area: "Indoor AC", cap: 4 },
      { number: "M-03", area: "Indoor AC", cap: 4 },
      { number: "M-04", area: "Indoor AC", cap: 6 },
      { number: "O-01", area: "Outdoor / Teras", cap: 4 },
      { number: "O-02", area: "Outdoor / Teras", cap: 4 },
      { number: "VIP-1", area: "VIP Room", cap: 10 },
      { number: "TA-01", area: "Take Away / Ojol", cap: 1 }
    ];

    fnbState.tables = defaults.map((d, idx) => ({
      id: "TBL-" + (idx + 1) + "-" + Date.now(),
      tenant_id: tenantId,
      table_number: d.number,
      area_name: d.area,
      capacity: d.cap,
      status: "KOSONG", // KOSONG | TERISI | MENUNGGU_BILL
      active_bill_id: null,
      merged_into_table_id: null,
      updated_at: new Date().toISOString()
    }));

    saveFnbLocalCache();
    syncTablesToCloud(fnbState.tables);
  }

  async function pullFnbFromCloud(overrideTenantId) {
    const sb = getSupaClient();
    if (!sb) return;
    const rawTenant = String(overrideTenantId || getFnbTenantId()).trim().toUpperCase();
    const tenantCandidates = [
      rawTenant,
      rawTenant.startsWith("TENANT_") ? rawTenant.replace(/^TENANT_/, "") : "TENANT_" + rawTenant
    ];

    try {
      const [tblRes, billRes, kdsRes] = await Promise.all([
        sb.from("artur_tables").select("*").in("tenant_id", tenantCandidates).order("table_number", { ascending: true }),
        sb.from("artur_open_bills").select("*").in("tenant_id", tenantCandidates).eq("status", "OPEN"),
        sb
          .from("artur_kds_orders")
          .select("*")
          .in("tenant_id", tenantCandidates)
          .order("created_at", { ascending: false })
          .limit(60)
      ]);

      if (Array.isArray(tblRes.data) && tblRes.data.length > 0) {
        // Gabungkan status meja dari cloud ke state lokal
        tblRes.data.forEach((cloudTbl) => {
          const localIdx = fnbState.tables.findIndex(
            (t) =>
              t.id === cloudTbl.id ||
              String(t.table_number || "").trim().toUpperCase() === String(cloudTbl.table_number || "").trim().toUpperCase()
          );
          if (localIdx >= 0) {
            fnbState.tables[localIdx] = { ...fnbState.tables[localIdx], ...cloudTbl };
          } else {
            fnbState.tables.push(cloudTbl);
          }
        });
      }

      if (Array.isArray(billRes.data)) {
        // Pastikan setiap open bill aktif (termasuk dari QR Self-Order) menandai mejanya sebagai TERISI
        billRes.data.forEach((cloudBill) => {
          const bIdx = fnbState.openBills.findIndex((b) => b.id === cloudBill.id);
          if (bIdx >= 0) fnbState.openBills[bIdx] = cloudBill;
          else fnbState.openBills.unshift(cloudBill);

          const matchedTbl = fnbState.tables.find(
            (t) =>
              t.id === cloudBill.table_id ||
              String(t.table_number || "").trim().toUpperCase() === String(cloudBill.table_number || "").trim().toUpperCase()
          );
          if (matchedTbl && matchedTbl.status === "KOSONG") {
            matchedTbl.status = "TERISI";
            matchedTbl.active_bill_id = cloudBill.id;
          }
        });
        // Tandai bill yang sudah PAID/VOID di cloud
        const cloudOpenIds = new Set(billRes.data.map((b) => b.id));
        fnbState.openBills = fnbState.openBills.filter((b) => b.status !== "OPEN" || cloudOpenIds.has(b.id) || String(b.id).startsWith("BILL-"));
      }

      if (Array.isArray(kdsRes.data) && kdsRes.data.length > 0) {
        kdsRes.data.forEach((cloudKds) => {
          const kIdx = fnbState.kdsOrders.findIndex((k) => k.id === cloudKds.id);
          if (kIdx >= 0) fnbState.kdsOrders[kIdx] = cloudKds;
          else fnbState.kdsOrders.unshift(cloudKds);
        });
      }

      saveFnbLocalCache();
      const tab = getActiveTabName();
      if (tab === "fnb_tables" || tab === "fnb_kds") {
        rerenderPosScreen();
      }
    } catch (e) {}
  }

  async function syncTablesToCloud(tablesList) {
    const sb = getSupaClient();
    if (!sb || !Array.isArray(tablesList) || !tablesList.length) return;
    try {
      await sb.from("artur_tables").upsert(tablesList, { onConflict: "id" });
    } catch (e) {}
  }

  async function syncFnbToCloud(billObj, kdsObj) {
    const sb = getSupaClient();
    if (!sb) return;
    try {
      if (fnbState.tables.length > 0) {
        await sb.from("artur_tables").upsert(fnbState.tables, { onConflict: "id" });
      }
      if (billObj) {
        await sb.from("artur_open_bills").upsert(billObj, { onConflict: "id" });
      }
      if (kdsObj) {
        await sb.from("artur_kds_orders").upsert(kdsObj, { onConflict: "id" });
      }
    } catch (e) {}
  }

  function setupFnbSupabaseRealtime() {
    const sb = getSupaClient();
    if (!sb || fnbState.realtimeChannel) return;
    const tenantId = getFnbTenantId();

    try {
      fnbState.realtimeChannel = sb
        .channel("artur-fnb-rt-" + tenantId)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "artur_tables", filter: `tenant_id=eq.${tenantId}` },
          (payload) => {
            if (payload?.new?.status === "MENUNGGU_BILL") {
              playFnbNotificationBell();
              if (typeof showToast === "function") {
                showToast(`🔔 ${payload.new.table_number} memanggil pelayan / minta tagihan bill!`, "warning");
              }
            }
            pullFnbFromCloud(tenantId);
          }
        )
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "artur_open_bills", filter: `tenant_id=eq.${tenantId}` },
          () => pullFnbFromCloud(tenantId)
        )
        .on(
          "postgres_changes",
          { event: "INSERT", schema: "public", table: "artur_kds_orders", filter: `tenant_id=eq.${tenantId}` },
          () => {
            playFnbNotificationBell();
            if (typeof showToast === "function") {
              showToast("🔥 Pesanan dapur / QR Meja baru masuk!", "info");
            }
            pullFnbFromCloud(tenantId);
          }
        )
        .subscribe();
    } catch (e) {}
  }

  function playFnbNotificationBell() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(587.33, ctx.currentTime + 0.25);
      gain.gain.setValueAtTime(0.2, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.36);
    } catch (e) {}
  }

  // ==========================================================================
  // 3. HOOK KE SIDEBAR, TAB, KASIR POS & HALAMAN PRODUK
  // ==========================================================================
  function startPersistentDomWatcher() {
    let watcherDebounce = null;
    let isMutating = false;

    const observer = new MutationObserver(() => {
      if (isMutating) return;
      clearTimeout(watcherDebounce);
      watcherDebounce = setTimeout(() => {
        isMutating = true;
        try {
          if (!document.getElementById("nav-fnb-tables")) {
            injectSidebarNavigation();
          }
          const tab = getActiveTabName();
          if (tab === "pos" && !document.getElementById("fnb-pos-cart-bar")) {
            injectPosFnbActionBar();
          }
          if (tab === "products") {
            injectMenuSetupButtonsToProducts();
          }
        } finally {
          isMutating = false;
        }
      }, 60);
    });

    const targetNode = document.getElementById("main-app") || document.body;
    observer.observe(targetNode, { childList: true, subtree: true });
  }

  function injectSidebarNavigation() {
    const nav = document.getElementById("sidebar-nav");
    if (!nav || document.getElementById("nav-fnb-tables")) return;

    const currentTab = getActiveTabName();
    const isTablesActive = currentTab === "fnb_tables";
    const isKdsActive = currentTab === "fnb_kds";
    const isCrmActive = currentTab === "crm_members";

    const wrapper = document.createElement("div");
    wrapper.id = "fnb-sidebar-section";
    wrapper.className = "pt-2 mt-2 border-t border-slate-800 space-y-1";
    wrapper.innerHTML = `
      <div class="px-3.5 py-1 text-[10px] font-extrabold uppercase tracking-wider text-amber-400">Operasional F&amp;B &amp; Ritel</div>
      <button type="button" id="nav-fnb-tables" onclick="switchTab('fnb_tables')" class="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl transition ${
        isTablesActive
          ? "bg-gradient-to-r from-amber-500 to-orange-500 text-navy-950 font-extrabold shadow-md"
          : "text-slate-300 hover:bg-slate-800/70 hover:text-white"
      }">
        <span class="flex items-center gap-3 min-w-0">
          <i data-lucide="utensils" class="w-4 h-4 shrink-0 ${isTablesActive ? "text-navy-950" : "text-amber-400"}"></i>
          <span class="truncate">Denah Meja &amp; Bill</span>
        </span>
        <span id="badge-fnb-tables" class="px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-400/20 text-amber-300">0</span>
      </button>

      <button type="button" id="nav-fnb-kds" onclick="switchTab('fnb_kds')" class="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl transition ${
        isKdsActive
          ? "bg-gradient-to-r from-rose-500 to-red-600 text-white font-extrabold shadow-md"
          : "text-slate-300 hover:bg-slate-800/70 hover:text-white"
      }">
        <span class="flex items-center gap-3 min-w-0">
          <i data-lucide="flame" class="w-4 h-4 shrink-0 ${isKdsActive ? "text-white" : "text-rose-400"}"></i>
          <span class="truncate">Kitchen Display (KDS)</span>
        </span>
        <span id="badge-fnb-kds" class="px-2 py-0.5 rounded-full text-[10px] font-black bg-rose-500 text-white">0</span>
      </button>

      <button type="button" id="nav-crm-members" onclick="switchTab('crm_members')" class="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl transition ${
        isCrmActive
          ? "bg-gradient-to-r from-emerald-500 to-teal-600 text-white font-extrabold shadow-md"
          : "text-slate-300 hover:bg-slate-800/70 hover:text-white"
      }">
        <span class="flex items-center gap-3 min-w-0">
          <i data-lucide="award" class="w-4 h-4 shrink-0 ${isCrmActive ? "text-white" : "text-emerald-400"}"></i>
          <span class="truncate">Member &amp; Poin CRM</span>
        </span>
        <span id="badge-crm-members" class="px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-500/20 text-emerald-300">${
          (getCoreAppState()?.members || []).length
        }</span>
      </button>
    `;

    const firstBtn = nav.querySelector("button");
    if (firstBtn && firstBtn.nextSibling) {
      nav.insertBefore(wrapper, firstBtn.nextSibling);
    } else {
      nav.appendChild(wrapper);
    }

    updateSidebarBadges();
    if (typeof safeIcons === "function") safeIcons();
  }

  function updateSidebarBadges() {
    const occupiedCount = fnbState.tables.filter((t) => !t.merged_into_table_id && t.status !== "KOSONG").length;
    const alertCount = fnbState.tables.filter((t) => t.status === "MENUNGGU_BILL").length +
      fnbState.openBills.filter((b) => b.status === "OPEN" && b.has_unread_qr_order).length;
    const activeKdsCount = fnbState.kdsOrders.filter((k) => k.status !== "SELESAI").length;

    const tblBadge = document.getElementById("badge-fnb-tables");
    const kdsBadge = document.getElementById("badge-fnb-kds");

    if (tblBadge) {
      tblBadge.textContent = alertCount > 0 ? `${occupiedCount} • !` : String(occupiedCount);
      tblBadge.className = alertCount > 0
        ? "px-2 py-0.5 rounded-full text-[10px] font-black bg-rose-600 text-white animate-pulse"
        : "px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-400/20 text-amber-300";
    }
    if (kdsBadge) {
      kdsBadge.textContent = String(activeKdsCount);
    }
  }

  function hookCorePosFunctions() {
    // 1. Hook renderSidebarMenu
    if (typeof window.renderSidebarMenu === "function" && !window.renderSidebarMenu._fnbHooked) {
      const origRenderSidebar = window.renderSidebarMenu;
      window.renderSidebarMenu = function () {
        origRenderSidebar.apply(this, arguments);
        injectSidebarNavigation();
      };
      window.renderSidebarMenu._fnbHooked = true;
    }

    // 2. Hook switchTab
    if (typeof window.switchTab === "function" && !window.switchTab._fnbHooked) {
      const origSwitchTab = window.switchTab;
      window.switchTab = function (tabId) {
        if (tabId === "fnb_tables" || tabId === "fnb_kds" || tabId === "crm_members") {
          window.activeTab = tabId;
          try {
            if (typeof activeTab !== "undefined") activeTab = tabId;
          } catch (e) {}
          if (typeof window.toggleMobileSidebar === "function") window.toggleMobileSidebar(false);
          if (typeof window.renderSidebarMenu === "function") window.renderSidebarMenu();

          const titleEl = document.getElementById("topbar-title");
          const subEl = document.getElementById("topbar-subtitle");
          if (tabId === "fnb_tables") {
            if (titleEl) titleEl.textContent = "Denah Meja & Open Bill";
            if (subEl) subEl.textContent = "Kelola meja restoran, Transfer/Merge Table, Split Bill & QR Self-Order";
          } else if (tabId === "fnb_kds") {
            if (titleEl) titleEl.textContent = "Kitchen Display System (KDS)";
            if (subEl) subEl.textContent = "Monitor antrian masak dapur & barista secara real-time";
          } else {
            if (titleEl) titleEl.textContent = "CRM Loyalty Member & Poin";
            if (subEl) subEl.textContent = "Database pelanggan tetap, akumulasi poin belanja & penukaran reward";
          }
          rerenderPosScreen();
          return;
        }
        origSwitchTab.apply(this, arguments);
      };
      window.switchTab._fnbHooked = true;
    }

    // 3. Hook renderCurrentModule
    if (typeof window.renderCurrentModule === "function" && !window.renderCurrentModule._fnbHooked) {
      const origRenderModule = window.renderCurrentModule;
      window.renderCurrentModule = function () {
        const container = document.getElementById("module-container");
        const tab = getActiveTabName();
        updateSidebarBadges();

        if (tab === "fnb_tables" && container) {
          renderTablesView(container);
          if (typeof safeIcons === "function") safeIcons();
          return;
        }
        if (tab === "fnb_kds" && container) {
          renderKdsView(container);
          if (typeof safeIcons === "function") safeIcons();
          return;
        }
        if (tab === "crm_members" && container) {
          renderCrmMembersView(container);
          if (typeof safeIcons === "function") safeIcons();
          return;
        }

        if (tab === "pos") {
          applyWholesalePricingToCart();
        }

        origRenderModule.apply(this, arguments);

        if (tab === "pos") {
          injectPosFnbActionBar();
        } else if (tab === "products") {
          injectMenuSetupButtonsToProducts();
        }
      };
      window.renderCurrentModule._fnbHooked = true;
    }

    // 4. Hook addToCart agar membuka pilihan Varian / Add-on jika tersedia
    //    serta otomatis menghitung ulang Harga Grosir Bertingkat
    if (typeof window.addToCart === "function" && !window.addToCart._fnbHooked) {
      const origAddToCart = window.addToCart;
      window.addToCart = function (productId) {
        const st = getCoreAppState();
        const prod = (st?.products || []).find((p) => p.id === productId);
        if (prod && Array.isArray(prod.modifiers) && prod.modifiers.length > 0) {
          openModifierSelectionModal(prod);
          return;
        }
        origAddToCart.apply(this, arguments);
        if (applyWholesalePricingToCart()) {
          rerenderPosScreen();
        }
      };
      window.addToCart._fnbHooked = true;
    }

    // 5. Hook finalizeTransaction agar meja otomatis kosong setelah bill dibayar lunas,
    //    memproses poin CRM member, membuat Jurnal Akuntansi, dan menampilkan Struk WA
    if (typeof window.finalizeTransaction === "function" && !window.finalizeTransaction._fnbHooked) {
      const origFinalizeTx = window.finalizeTransaction;
      window.finalizeTransaction = function () {
        const st = getCoreAppState();
        const beforeLen = Array.isArray(st?.transactions) ? st.transactions.length : 0;
        const res = origFinalizeTx.apply(this, arguments);
        const afterLen = Array.isArray(st?.transactions) ? st.transactions.length : 0;

        if (afterLen > beforeLen) {
          const latestTx = st.transactions[st.transactions.length - 1];
          const loyaltyInfo = processMemberLoyaltyOnCheckout(latestTx);
          postFnbAccountingJournal(latestTx);

          if (fnbState.activeBillIdForPos) {
            finalizePaidOpenBill(fnbState.activeBillIdForPos);
          } else if (fnbState.splitPartialContext) {
            finalizePartialSplitBillPayment();
          }

          showWhatsAppReceiptQuickModal(
            latestTx,
            loyaltyInfo.memberObj,
            loyaltyInfo.earnedPts,
            loyaltyInfo.usedPts
          );
        }
        return res;
      };
      window.finalizeTransaction._fnbHooked = true;
    }
  }

  // ==========================================================================
  // 4. SETUP UPLOAD FOTO MENU, DESKRIPSI & VARIAN/ADD-ON (DI HALAMAN PRODUK)
  // ==========================================================================
  function injectMenuSetupButtonsToProducts() {
    const container = document.getElementById("module-container");
    if (!container) return;

    let hasDomChanged = false;

    // Tambahkan banner informasi di atas daftar produk
    if (!document.getElementById("fnb-menu-setup-banner")) {
      const banner = document.createElement("div");
      banner.id = "fnb-menu-setup-banner";
      banner.className =
        "mb-3 p-3.5 rounded-2xl bg-gradient-to-r from-amber-500/15 to-cyanbrand-500/10 border border-amber-500/30 flex flex-wrap items-center justify-between gap-2 text-xs";
      banner.innerHTML = `
        <div class="flex items-center gap-2.5">
          <div class="w-8 h-8 rounded-xl bg-amber-500 text-navy-950 flex items-center justify-center shrink-0">
            <i data-lucide="image-plus" class="w-4 h-4"></i>
          </div>
          <div>
            <div class="font-extrabold text-slate-900 dark:text-white">Kustomisasi Tampilan Self-Order QR &amp; Varian Menu</div>
            <div class="text-[11px] text-slate-500 dark:text-slate-400">Klik tombol <b>"Foto &amp; Varian"</b> pada baris produk di bawah untuk upload foto menu, deskripsi, serta add-on topping.</div>
          </div>
        </div>
      `;
      container.prepend(banner);
      hasDomChanged = true;
    }

    const st = getCoreAppState();
    const rows = container.querySelectorAll("table tbody tr");
    if (rows.length && Array.isArray(st?.products)) {
      rows.forEach((tr) => {
        if (tr.dataset.fnbMenuInjected === "1" || tr.querySelector(".btn-setup-fnb-menu")) return;
        tr.dataset.fnbMenuInjected = "1";

        const rowText = tr.textContent || "";
        const matchedProd = st.products.find(
          (p) => p.sku && p.name && rowText.includes(p.sku) && rowText.includes(p.name)
        );
        if (!matchedProd) return;

        const hasPhoto = Boolean(matchedProd.imageUrl);
        const modCount = Array.isArray(matchedProd.modifiers) ? matchedProd.modifiers.length : 0;
        const tierCount = Array.isArray(matchedProd.wholesaleTiers) ? matchedProd.wholesaleTiers.length : 0;
        const stationTag = matchedProd.kdsStation && matchedProd.kdsStation !== "KITCHEN" ? ` • ${matchedProd.kdsStation}` : "";

        const actionCell = tr.lastElementChild;
        if (actionCell) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className =
            "btn-setup-fnb-menu px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-700 dark:text-amber-300 text-[11px] font-extrabold mr-1.5 inline-flex items-center gap-1";
          btn.innerHTML = `
            <span>${hasPhoto ? "🖼️" : "📷"} Varian (${modCount}) &amp; Grosir (${tierCount})${stationTag}</span>
          `;
          btn.onclick = () => window.openMenuMediaAndModifierModal(matchedProd.id);
          actionCell.prepend(btn);
          hasDomChanged = true;
        }
      });
    }

    if (hasDomChanged && typeof safeIcons === "function") safeIcons();
  }

  // Kompresi gambar otomatis di sisi client (max 500px, JPEG 78%) agar ringan di QR Self-Order & Supabase
  function compressMenuImageFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = function (ev) {
        const img = new Image();
        img.onload = function () {
          const MAX_DIM = 520;
          let width = img.width;
          let height = img.height;

          if (width > height && width > MAX_DIM) {
            height = Math.round((height * MAX_DIM) / width);
            width = MAX_DIM;
          } else if (height >= width && height > MAX_DIM) {
            width = Math.round((width * MAX_DIM) / height);
            height = MAX_DIM;
          }

          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0, width, height);

          const compressedDataUrl = canvas.toDataURL("image/jpeg", 0.78);
          resolve(compressedDataUrl);
        };
        img.onerror = reject;
        img.src = ev.target.result;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  window.openMenuMediaAndModifierModal = function (productId) {
    const st = getCoreAppState();
    const prod = (st?.products || []).find((p) => p.id === productId);
    if (!prod) return;
    if (!Array.isArray(prod.modifiers)) prod.modifiers = [];
    if (!Array.isArray(prod.wholesaleTiers)) prod.wholesaleTiers = [];

    const rawMaterials = st?.rawMaterials || [];

    const renderWholesaleTiersHtml = () => {
      if (!prod.wholesaleTiers.length) {
        return `<div class="p-4 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 text-center text-slate-400 text-xs">Belum ada harga grosir bertingkat (Contoh: Beli &ge; 6 pcs Rp 18.000, Beli &ge; 12 pcs Rp 16.500).</div>`;
      }
      const sorted = [...prod.wholesaleTiers].sort((a, b) => Number(a.minQty) - Number(b.minQty));
      const normalPrice = Number(prod.price) || 0;
      return sorted
        .map(
          (tier, idx) => {
            const discPct = normalPrice > 0 && tier.unitPrice < normalPrice
              ? Math.round(((normalPrice - tier.unitPrice) / normalPrice) * 100)
              : 0;
            return `
          <div class="flex items-center justify-between bg-white dark:bg-slate-900 px-4 py-3 rounded-xl border border-slate-200 dark:border-slate-700 shadow-2xs">
            <div class="flex flex-wrap items-center gap-2">
              <span class="px-2.5 py-1 rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 font-black text-xs">Min. Beli ${tier.minQty} pcs</span>
              <span class="font-mono font-black text-sm text-slate-800 dark:text-slate-100">${formatRp(tier.unitPrice)} <span class="text-xs font-normal text-slate-400">/ pcs</span></span>
              ${discPct > 0 ? `<span class="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-300 text-[11px] font-extrabold">Hemat ${discPct}%</span>` : ""}
            </div>
            <button type="button" onclick="window.removeWholesaleTier('${prod.id}', ${idx})" class="px-2.5 py-1 rounded-lg text-rose-500 hover:bg-rose-500/10 font-bold text-xs">Hapus</button>
          </div>`;
          }
        )
        .join("");
    };

    const renderGroupsHtml = () => {
      if (!prod.modifiers.length) {
        return `<div class="p-3.5 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 text-center text-slate-400">Belum ada grup varian/add-on (contoh: Ukuran Cup, Level Pedas, Extra Topping).</div>`;
      }
      return prod.modifiers
        .map(
          (grp, gIdx) => `
          <div class="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 space-y-2">
            <div class="flex items-center justify-between gap-2">
              <div>
                <span class="font-extrabold text-xs">${escapeHtml(grp.groupName)}</span>
                <span class="ml-2 px-2 py-0.5 rounded text-[10px] font-bold ${
                  grp.selectionType === "SINGLE"
                    ? "bg-cyanbrand-500/20 text-brand-700 dark:text-cyanbrand-300"
                    : "bg-amber-500/20 text-amber-700 dark:text-amber-300"
                }">
                  ${grp.selectionType === "SINGLE" ? "Pilih 1 (Wajib/Varian)" : "Pilih Banyak (Add-on)"}
                </span>
              </div>
              <button type="button" onclick="window.removeModifierGroup('${prod.id}', ${gIdx})" class="text-rose-500 hover:underline font-bold text-[11px]">Hapus Grup</button>
            </div>
            <div class="space-y-1.5">
              ${(grp.options || [])
                .map((opt, oIdx) => {
                  const mat = rawMaterials.find((m) => m.id === opt.materialId);
                  return `
                  <div class="flex items-center justify-between bg-white dark:bg-slate-900 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700">
                    <div>
                      <span class="font-bold">${escapeHtml(opt.label)}</span>
                      <span class="ml-2 text-emerald-600 dark:text-emerald-400 font-mono font-bold">+Rp ${Number(
                        opt.extraPrice || 0
                      ).toLocaleString("id-ID")}</span>
                      ${
                        mat
                          ? `<span class="ml-2 text-[10px] px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500">Potong: ${opt.deductQty} ${escapeHtml(mat.unit)} ${escapeHtml(mat.name)}</span>`
                          : ""
                      }
                    </div>
                    <button type="button" onclick="window.removeModifierOption('${prod.id}', ${gIdx}, ${oIdx})" class="text-rose-500 text-xs font-bold">✕</button>
                  </div>`;
                })
                .join("")}
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-4 gap-1.5 pt-1">
              <input type="text" id="opt-name-${gIdx}" placeholder="Nama opsi (mis: Large)" class="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs" />
              <input type="number" id="opt-price-${gIdx}" placeholder="Harga +Rp (0)" class="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs" />
              <select id="opt-mat-${gIdx}" class="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs">
                <option value="">-- Tanpa Potong Bahan --</option>
                ${rawMaterials.map((m) => `<option value="${m.id}">${escapeHtml(m.name)} (${escapeHtml(m.unit)})</option>`).join("")}
              </select>
              <div class="flex gap-1.5">
                <input type="number" step="0.01" id="opt-qty-${gIdx}" placeholder="Qty BOM" class="w-20 px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs" />
                <button type="button" onclick="window.addModifierOption('${prod.id}', ${gIdx})" class="flex-1 px-2.5 py-1.5 rounded-lg bg-brand-600 text-white font-bold text-xs">+ Opsi</button>
              </div>
            </div>
          </div>`
        )
        .join("");
    };

    openModal(
      `
      <div class="p-6 max-h-[90vh] overflow-y-auto space-y-5 text-xs">
        <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
          <div>
            <span class="px-2 py-0.5 rounded bg-amber-500/20 text-amber-600 dark:text-amber-300 font-extrabold text-[10px]">SETUP FOTO SELF-ORDER &amp; VARIAN MENU</span>
            <h3 class="text-base font-black mt-1">${escapeHtml(prod.name)} (${escapeHtml(prod.sku)})</h3>
          </div>
          <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">✕</button>
        </div>

        <!-- Bagian 1: Upload Foto Menu & Deskripsi Self-Order -->
        <div class="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-3">
          <div class="font-extrabold text-sm flex items-center justify-between">
            <span>1. Foto Menu &amp; Deskripsi (Tampil di QR Self-Order Pelanggan)</span>
            ${
              prod.imageUrl
                ? `<button type="button" id="btn-remove-menu-photo" class="text-[11px] font-bold text-rose-500 hover:underline">Hapus Foto</button>`
                : ""
            }
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-3 gap-4 items-center">
            <div class="aspect-square rounded-2xl border-2 border-dashed border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 overflow-hidden flex items-center justify-center relative">
              ${
                prod.imageUrl
                  ? `<img id="preview-menu-photo" src="${prod.imageUrl}" alt="Foto Menu" class="w-full h-full object-cover" />`
                  : `<div id="preview-menu-placeholder" class="text-center p-3 text-slate-400">
                      <div class="text-2xl mb-1">🍽️</div>
                      <div class="text-[10px] font-bold">Belum Ada Foto</div>
                    </div>`
              }
            </div>

            <div class="sm:col-span-2 space-y-2.5">
              <div>
                <label class="block font-bold mb-1">Upload Foto dari Perangkat (JPG / PNG / WebP)</label>
                <input type="file" id="input-upload-menu-photo" accept="image/*" class="w-full text-xs file:mr-3 file:py-2 file:px-3.5 file:rounded-xl file:border-0 file:text-xs file:font-extrabold file:bg-amber-500 file:text-navy-950 hover:file:bg-amber-400 cursor-pointer" />
                <p class="text-[10px] text-slate-400 mt-1">Foto otomatis dikompresi agar cepat dibuka pelanggan di HP.</p>
              </div>
              <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div class="flex items-center gap-2">
                  <label class="text-[11px] font-extrabold text-slate-600 dark:text-slate-300">Stasiun KDS:</label>
                  <select id="input-menu-kds-station" class="px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-extrabold text-xs">
                    <option value="KITCHEN" ${(prod.kdsStation || "KITCHEN") === "KITCHEN" ? "selected" : ""}>🍳 Kitchen (Dapur Utama)</option>
                    <option value="BAR" ${prod.kdsStation === "BAR" ? "selected" : ""}>🍹 Bar / Barista (Minuman)</option>
                    <option value="PASTRY" ${prod.kdsStation === "PASTRY" ? "selected" : ""}>🥐 Pastry / Dessert</option>
                  </select>
                </div>
                <label class="inline-flex items-center gap-2 font-bold cursor-pointer">
                  <input type="checkbox" id="input-menu-best-seller" ${prod.isBestSeller ? "checked" : ""} class="accent-amber-500 w-4 h-4" />
                  <span>Favorit (Best Seller)</span>
                </label>
                <button type="button" id="btn-save-menu-media" class="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-navy-950 font-extrabold shadow">Simpan Foto &amp; Info</button>
              </div>
            </div>
          </div>
        </div>

        <!-- Bagian 2: Harga Grosir Bertingkat (Tiered Pricing Ritel & Paket) -->
        <div class="p-4 rounded-2xl bg-emerald-50/60 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800/60 space-y-3.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div class="font-extrabold text-sm text-emerald-800 dark:text-emerald-300">2. Harga Grosir Bertingkat (Otomatis Berubah Sesuai Qty Beli)</div>
              <div class="text-[11px] text-slate-500 dark:text-slate-400">Harga Normal Eceran: <b class="font-mono text-slate-800 dark:text-slate-200">${formatRp(prod.price)} / pcs</b></div>
            </div>
            <div class="flex items-center gap-1.5">
              <span class="text-[10px] font-bold text-slate-400">Preset Qty:</span>
              <button type="button" onclick="document.getElementById('new-tier-min-qty').value=6" class="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-[11px] font-extrabold hover:border-emerald-500">6 pcs</button>
              <button type="button" onclick="document.getElementById('new-tier-min-qty').value=12" class="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-[11px] font-extrabold hover:border-emerald-500">12 pcs</button>
              <button type="button" onclick="document.getElementById('new-tier-min-qty').value=24" class="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-[11px] font-extrabold hover:border-emerald-500">24 pcs</button>
            </div>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
            <div class="sm:col-span-4 space-y-1">
              <label class="block text-[11px] font-extrabold text-slate-700 dark:text-slate-200">Minimal Qty Beli (Pcs)</label>
              <input type="number" min="2" id="new-tier-min-qty" placeholder="Contoh: 6" class="w-full px-4 py-3 text-base rounded-xl border-2 border-slate-300 dark:border-slate-600 focus:border-emerald-500 outline-none bg-white dark:bg-slate-900 font-mono font-black" />
            </div>
            <div class="sm:col-span-5 space-y-1">
              <label class="block text-[11px] font-extrabold text-slate-700 dark:text-slate-200">Harga Satuan Grosir (Rp)</label>
              <input type="number" min="0" id="new-tier-unit-price" placeholder="Contoh: 18000" class="w-full px-4 py-3 text-base rounded-xl border-2 border-slate-300 dark:border-slate-600 focus:border-emerald-500 outline-none bg-white dark:bg-slate-900 font-mono font-black" />
            </div>
            <div class="sm:col-span-3">
              <button type="button" onclick="window.addWholesaleTier('${prod.id}')" class="w-full py-3.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold shadow-md transition">
                + Tambah Level
              </button>
            </div>
          </div>
          <div class="space-y-2">${renderWholesaleTiersHtml()}</div>
        </div>

        <!-- Bagian 3: Varian & Add-On Modifier -->
        <div class="space-y-3">
          <div class="font-extrabold text-sm">3. Varian, Level &amp; Add-On Topping (Opsional)</div>
          <div class="p-3 rounded-2xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 flex flex-col sm:flex-row gap-2">
            <input type="text" id="new-mod-group-name" placeholder="Nama Grup (mis: Ukuran Cup / Level Pedas / Topping)" class="flex-1 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-semibold" />
            <select id="new-mod-group-type" class="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-semibold">
              <option value="SINGLE">Pilih Satu (Radio)</option>
              <option value="MULTIPLE">Pilih Banyak (Checkbox Add-on)</option>
            </select>
            <button type="button" onclick="window.addModifierGroup('${prod.id}')" class="px-4 py-2 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold">+ Tambah Grup</button>
          </div>
          <div class="space-y-2.5">${renderGroupsHtml()}</div>
        </div>
      </div>
    `,
      "max-w-3xl"
    );

    let pendingImageDataUrl = prod.imageUrl || "";

    const fileInput = document.getElementById("input-upload-menu-photo");
    if (fileInput) {
      fileInput.onchange = async (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        try {
          pendingImageDataUrl = await compressMenuImageFile(file);
          const prevImg = document.getElementById("preview-menu-photo");
          if (prevImg) {
            prevImg.src = pendingImageDataUrl;
          } else {
            const ph = document.getElementById("preview-menu-placeholder");
            if (ph && ph.parentNode) {
              ph.parentNode.innerHTML = `<img id="preview-menu-photo" src="${pendingImageDataUrl}" alt="Foto Menu" class="w-full h-full object-cover" />`;
            }
          }
        } catch (err) {
          if (typeof showToast === "function") showToast("Gagal memproses gambar", "error");
        }
      };
    }

    const removePhotoBtn = document.getElementById("btn-remove-menu-photo");
    if (removePhotoBtn) {
      removePhotoBtn.onclick = () => {
        prod.imageUrl = "";
        persistCoreStateToCloud();
        window.openMenuMediaAndModifierModal(prod.id);
      };
    }

    const saveMediaBtn = document.getElementById("btn-save-menu-media");
    if (saveMediaBtn) {
      saveMediaBtn.onclick = () => {
        prod.imageUrl = pendingImageDataUrl;
        prod.description = document.getElementById("input-menu-description")?.value.trim() || "";
        prod.kdsStation = document.getElementById("input-menu-kds-station")?.value || "KITCHEN";
        prod.isBestSeller = Boolean(document.getElementById("input-menu-best-seller")?.checked);

        persistCoreStateToCloud();
        rerenderPosScreen();
        if (typeof showToast === "function") {
          showToast(`Foto & info menu "${prod.name}" tersimpan & tersinkron ke Self-Order QR!`, "success");
        }
        closeModal();
      };
    }
  };

  window.addModifierGroup = function (productId) {
    const st = getCoreAppState();
    const prod = (st?.products || []).find((p) => p.id === productId);
    const name = document.getElementById("new-mod-group-name")?.value.trim();
    const selectionType = document.getElementById("new-mod-group-type")?.value || "SINGLE";
    if (!prod || !name) return;
    prod.modifiers.push({ groupName: name, selectionType, options: [] });
    persistCoreStateToCloud();
    window.openMenuMediaAndModifierModal(productId);
  };

  window.removeModifierGroup = function (productId, gIdx) {
    const st = getCoreAppState();
    const prod = (st?.products || []).find((p) => p.id === productId);
    if (!prod) return;
    prod.modifiers.splice(gIdx, 1);
    persistCoreStateToCloud();
    window.openMenuMediaAndModifierModal(productId);
  };

  window.addModifierOption = function (productId, gIdx) {
    const st = getCoreAppState();
    const prod = (st?.products || []).find((p) => p.id === productId);
    if (!prod || !prod.modifiers[gIdx]) return;
    const label = document.getElementById(`opt-name-${gIdx}`)?.value.trim();
    const extraPrice = Number(document.getElementById(`opt-price-${gIdx}`)?.value || 0);
    const materialId = document.getElementById(`opt-mat-${gIdx}`)?.value || "";
    const deductQty = Number(document.getElementById(`opt-qty-${gIdx}`)?.value || 0);
    if (!label) return;

    prod.modifiers[gIdx].options.push({
      id: "opt_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
      label,
      extraPrice,
      materialId,
      deductQty
    });
    persistCoreStateToCloud();
    window.openMenuMediaAndModifierModal(productId);
  };

  window.removeModifierOption = function (productId, gIdx, oIdx) {
    const st = getCoreAppState();
    const prod = (st?.products || []).find((p) => p.id === productId);
    if (!prod || !prod.modifiers[gIdx]) return;
    prod.modifiers[gIdx].options.splice(oIdx, 1);
    persistCoreStateToCloud();
    window.openMenuMediaAndModifierModal(productId);
  };

  window.addWholesaleTier = function (productId) {
    const st = getCoreAppState();
    const prod = (st?.products || []).find((p) => p.id === productId);
    if (!prod) return;
    if (!Array.isArray(prod.wholesaleTiers)) prod.wholesaleTiers = [];

    const minQty = parseInt(document.getElementById("new-tier-min-qty")?.value || "0", 10);
    const unitPrice = Number(document.getElementById("new-tier-unit-price")?.value || "0");
    if (minQty < 2 || unitPrice <= 0) {
      if (typeof showToast === "function") showToast("Isi minimal qty (>=2) dan harga grosir dengan benar!", "warning");
      return;
    }

    const existingIdx = prod.wholesaleTiers.findIndex((t) => Number(t.minQty) === minQty);
    if (existingIdx >= 0) {
      prod.wholesaleTiers[existingIdx].unitPrice = unitPrice;
    } else {
      prod.wholesaleTiers.push({ minQty, unitPrice });
    }
    prod.wholesaleTiers.sort((a, b) => Number(a.minQty) - Number(b.minQty));

    persistCoreStateToCloud();
    window.openMenuMediaAndModifierModal(productId);
  };

  window.removeWholesaleTier = function (productId, idx) {
    const st = getCoreAppState();
    const prod = (st?.products || []).find((p) => p.id === productId);
    if (!prod || !Array.isArray(prod.wholesaleTiers)) return;
    prod.wholesaleTiers.sort((a, b) => Number(a.minQty) - Number(b.minQty));
    prod.wholesaleTiers.splice(idx, 1);
    persistCoreStateToCloud();
    window.openMenuMediaAndModifierModal(productId);
  };

  function openModifierSelectionModal(prod, onConfirmCallback) {
    openModal(
      `
      <div class="p-6 max-h-[88vh] overflow-y-auto space-y-4 text-xs">
        <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
          <div class="flex items-center gap-3">
            ${
              prod.imageUrl
                ? `<img src="${prod.imageUrl}" alt="${escapeHtml(prod.name)}" class="w-12 h-12 rounded-xl object-cover border border-slate-200" />`
                : ""
            }
            <div>
              <h3 class="text-base font-extrabold">${escapeHtml(prod.name)}</h3>
              <p class="text-slate-500">Harga Dasar: <span class="font-bold text-amber-600">Rp ${Number(prod.price).toLocaleString("id-ID")}</span></p>
            </div>
          </div>
          <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">✕</button>
        </div>

        <form id="pos-modifier-select-form" class="space-y-4">
          ${prod.modifiers
            .map(
              (grp, gIdx) => `
              <div class="space-y-2">
                <div class="font-extrabold text-slate-700 dark:text-slate-200">${escapeHtml(grp.groupName)}</div>
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  ${(grp.options || [])
                    .map(
                      (opt, oIdx) => `
                      <label class="flex items-center justify-between p-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-amber-500 cursor-pointer bg-slate-50/70 dark:bg-slate-800/50">
                        <span class="flex items-center gap-2 font-semibold">
                          <input type="${grp.selectionType === "SINGLE" ? "radio" : "checkbox"}" name="mod_grp_${gIdx}" value="${escapeHtml(String(opt.id ?? oIdx))}" ${
                        grp.selectionType === "SINGLE" && oIdx === 0 ? "checked" : ""
                      } class="accent-amber-500" />
                          <span>${escapeHtml(opt.label)}</span>
                        </span>
                        <span class="font-mono font-bold text-emerald-600 dark:text-emerald-400">${
                          opt.extraPrice > 0 ? "+Rp " + Number(opt.extraPrice).toLocaleString("id-ID") : "Gratis"
                        }</span>
                      </label>`
                    )
                    .join("")}
                </div>
              </div>`
            )
            .join("")}

          <div>
            <label class="block font-bold mb-1">Catatan Khusus Dapur / Barista (Opsional)</label>
            <input type="text" id="mod-item-note" placeholder="Contoh: Es sedikit, jangan pedas..." class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
          </div>

          <div class="flex justify-end gap-2 pt-2">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold">Batal</button>
            <button type="submit" class="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-navy-950 font-extrabold">Tambahkan ke Pesanan</button>
          </div>
        </form>
      </div>
    `,
      "max-w-lg"
    );

    const formEl = document.getElementById("pos-modifier-select-form");
    if (formEl) {
      formEl.onsubmit = (e) => {
        e.preventDefault();
        const selectedOptions = [];
        let totalExtra = 0;

        prod.modifiers.forEach((grp, gIdx) => {
          const checkedInputs = formEl.querySelectorAll(`input[name="mod_grp_${gIdx}"]:checked`);
          checkedInputs.forEach((inp) => {
            const opt = (grp.options || []).find((o, idx) => String(o.id ?? idx) === String(inp.value));
            if (opt) {
              selectedOptions.push({
                groupName: grp.groupName,
                label: opt.label,
                extraPrice: Number(opt.extraPrice || 0),
                materialId: opt.materialId || "",
                deductQty: Number(opt.deductQty || 0)
              });
              totalExtra += Number(opt.extraPrice || 0);
            }
          });
        });

        const customNote = document.getElementById("mod-item-note")?.value.trim() || "";
        const modSummaryText = selectedOptions.map((o) => o.label).join(", ");
        const combinedNote = [modSummaryText, customNote].filter(Boolean).join(" | ");

        if (typeof onConfirmCallback === "function") {
          onConfirmCallback({
            productId: prod.id,
            name: modSummaryText ? `${prod.name} (${modSummaryText})` : prod.name,
            sku: prod.sku,
            price: Number(prod.price) + totalExtra,
            cost: Number(prod.cost || 0),
            qty: 1,
            promoPercent: Number(prod.promoPercent || 0),
            manualDiscountPercent: 0,
            note: combinedNote,
            selectedModifiers: selectedOptions
          });
          closeModal();
          return;
        }

        const activeCart = getCoreCart();
        const variantKey = `${prod.id}__${modSummaryText}__${customNote}`;
        const existing = activeCart.find((c) => c.variantKey === variantKey);
        if (existing) {
          existing.qty += 1;
        } else {
          activeCart.push({
            variantKey,
            productId: prod.id,
            name: modSummaryText ? `${prod.name} (${modSummaryText})` : prod.name,
            sku: prod.sku,
            price: Number(prod.price) + totalExtra,
            cost: Number(prod.cost || 0),
            qty: 1,
            promoPercent: Number(prod.promoPercent || 0),
            manualDiscountPercent: 0,
            note: combinedNote,
            selectedModifiers: selectedOptions
          });
        }

        deductModifierRawMaterials(selectedOptions, 1);
        applyWholesalePricingToCart();
        closeModal();
        rerenderPosScreen();
      };
    }
  }

  function deductModifierRawMaterials(selectedModifiers, itemQty) {
    const st = getCoreAppState();
    if (!Array.isArray(selectedModifiers) || !Array.isArray(st?.rawMaterials)) return;
    selectedModifiers.forEach((mod) => {
      if (mod.materialId && mod.deductQty > 0) {
        const mat = st.rawMaterials.find((m) => m.id === mod.materialId);
        if (mat) {
          mat.stock = Math.max(0, Number(mat.stock || 0) - Number(mod.deductQty) * Number(itemQty || 1));
        }
      }
    });
  }

  // ==========================================================================
  // 5. BAR AKSI OPEN BILL & CRM LOYALTY MEMBER DI KERANJANG KASIR UTAMA (POS)
  // ==========================================================================
  function createMultiStationKdsTickets({ tenantId, billId, tableNumber, orderType, items, notes, now }) {
    const st = getCoreAppState();
    const products = st?.products || [];
    const groupedByStation = {};

    (items || []).forEach((it) => {
      const prod = products.find((p) => p.id === (it.productId || it.id));
      const station = (it.station || prod?.kdsStation || "KITCHEN").toUpperCase();
      if (!groupedByStation[station]) groupedByStation[station] = [];
      groupedByStation[station].push({ ...it, station });
    });

    const stations = Object.keys(groupedByStation);
    if (!stations.length) return [];

    const tickets = stations.map((stationName) => ({
      id: "KDS-" + stationName + "-" + Date.now() + "-" + Math.random().toString(36).slice(2, 5),
      tenant_id: tenantId,
      bill_id: billId,
      order_number: "#" + String(Math.floor(100 + Math.random() * 900)),
      table_number: tableNumber,
      order_type: orderType,
      station: stationName,
      status: "ANTRI",
      items_json: groupedByStation[stationName],
      notes: notes || "",
      target_minutes: stationName === "BAR" ? 6 : 12,
      created_at: now,
      started_at: null,
      completed_at: null
    }));

    return tickets;
  }

  function injectPosFnbActionBar() {
    const container = document.getElementById("module-container");
    if (!container || document.getElementById("fnb-pos-cart-bar")) return;

    const checkoutBtn = container.querySelector('button[onclick="openCheckoutModal()"]');
    if (!checkoutBtn || !checkoutBtn.parentNode) return;

    const st = getCoreAppState();
    const members = st?.members || [];
    const activeMember = members.find((m) => m.id === fnbState.selectedMemberId);
    const pointValRp = Number(st?.loyaltyConfig?.pointValueRp || 500);
    const activeBill = fnbState.openBills.find((b) => b.id === fnbState.activeBillIdForPos && b.status === "OPEN");
    const splitBillParent = fnbState.splitPartialContext
      ? fnbState.openBills.find((b) => b.id === fnbState.splitPartialContext.parentBillId && b.status === "OPEN")
      : null;

    const wholesaleActiveCount = getCoreCart().filter((c) => c.isWholesaleApplied).length;

    const bar = document.createElement("div");
    bar.id = "fnb-pos-cart-bar";
    bar.className = "mt-2 p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 space-y-2";
    bar.innerHTML = `
      ${
        wholesaleActiveCount > 0
          ? `<div class="px-2.5 py-1 rounded-lg bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-[10px] font-extrabold flex items-center justify-between">
              <span>🏷️ Harga Grosir Otomatis Aktif (${wholesaleActiveCount} item)</span>
            </div>`
          : ""
      }

      <!-- CRM Member & Tukar Poin -->
      <div class="p-2 rounded-lg bg-white/80 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-700 space-y-1.5">
        <div class="flex items-center justify-between text-[10px] font-extrabold text-slate-600 dark:text-slate-300">
          <span>🎁 CRM Member &amp; Poin Loyalty</span>
          <button type="button" id="btn-pos-quick-add-member" class="text-emerald-600 dark:text-emerald-400 hover:underline">+ Member Baru</button>
        </div>
        <select id="select-pos-crm-member" class="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[11px] font-bold">
          <option value="">-- Tanpa Member (Pelanggan Umum) --</option>
          ${members
            .map(
              (m) =>
                `<option value="${m.id}" ${m.id === fnbState.selectedMemberId ? "selected" : ""}>${escapeHtml(
                  m.name
                )} (${escapeHtml(m.phone)}) • ${m.points} Poin</option>`
            )
            .join("")}
        </select>
        ${
          activeMember && Number(activeMember.points || 0) > 0
            ? `<div class="flex items-center justify-between gap-2 pt-0.5 text-[10px]">
                <span class="text-amber-600 dark:text-amber-300 font-bold">Tukar Poin (1 pt = ${formatRp(pointValRp)}):</span>
                <input type="number" id="input-pos-redeem-points" min="0" max="${activeMember.points}" value="${
                fnbState.redeemPointsUsed || 0
              }" class="w-20 px-2 py-1 rounded border border-amber-400 bg-white dark:bg-slate-900 font-mono font-bold text-right" />
              </div>`
            : ""
        }
      </div>

      <!-- Mode Meja / Open Bill -->
      <div class="flex items-center justify-between text-[11px]">
        <span class="font-bold text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
          <i data-lucide="utensils" class="w-3.5 h-3.5 text-amber-500"></i>
          ${
            splitBillParent
              ? `Split Bill Parsial: <b>Meja ${escapeHtml(splitBillParent.table_number)}</b>`
              : activeBill
              ? `Meja Aktif: <b>${escapeHtml(activeBill.table_number)}</b> (${escapeHtml(activeBill.customer_name)})`
              : "Mode Kasir Langsung (Take Away)"
          }
        </span>
        ${
          activeBill || splitBillParent
            ? `<button type="button" id="btn-fnb-detach-table" class="text-[10px] font-bold text-rose-500 hover:underline">Lepas Meja</button>`
            : ""
        }
      </div>
      <div class="grid grid-cols-2 gap-1.5">
        <button type="button" id="btn-fnb-save-open-bill" class="py-2 px-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-navy-950 text-[11px] font-extrabold flex items-center justify-center gap-1.5 shadow-sm transition">
          <i data-lucide="bell-ring" class="w-3.5 h-3.5"></i>
          <span>Simpan ke Meja / KDS</span>
        </button>
        <button type="button" id="btn-fnb-goto-tables" class="py-2 px-2.5 rounded-xl bg-white dark:bg-slate-800 hover:bg-slate-100 text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700 text-[11px] font-bold flex items-center justify-center gap-1.5 transition">
          <i data-lucide="layout-grid" class="w-3.5 h-3.5 text-amber-500"></i>
          <span>Pilih Meja</span>
        </button>
      </div>
    `;

    checkoutBtn.parentNode.insertAdjacentElement("afterend", bar);

    document.getElementById("select-pos-crm-member")?.addEventListener("change", (e) => {
      fnbState.selectedMemberId = e.target.value || null;
      fnbState.redeemPointsUsed = 0;
      const mbr = (getCoreAppState()?.members || []).find((m) => m.id === fnbState.selectedMemberId);
      if (mbr) {
        try {
          if (typeof cartCustomerName !== "undefined") cartCustomerName = `${mbr.name} (${mbr.phone})`;
        } catch (err) {}
      }
      const oldBar = document.getElementById("fnb-pos-cart-bar");
      if (oldBar) oldBar.remove();
      injectPosFnbActionBar();
    });

    document.getElementById("input-pos-redeem-points")?.addEventListener("change", (e) => {
      const mbr = (getCoreAppState()?.members || []).find((m) => m.id === fnbState.selectedMemberId);
      const maxPts = Number(mbr?.points || 0);
      fnbState.redeemPointsUsed = Math.max(0, Math.min(maxPts, parseInt(e.target.value || "0", 10)));
      e.target.value = fnbState.redeemPointsUsed;
    });

    document.getElementById("btn-pos-quick-add-member")?.addEventListener("click", () => {
      openAddCrmMemberModal(() => {
        const oldBar = document.getElementById("fnb-pos-cart-bar");
        if (oldBar) oldBar.remove();
        injectPosFnbActionBar();
      });
    });

    document.getElementById("btn-fnb-save-open-bill").onclick = openSaveToTableModal;
    document.getElementById("btn-fnb-goto-tables").onclick = () => navigatePosTab("fnb_tables");

    const detachBtn = document.getElementById("btn-fnb-detach-table");
    if (detachBtn) {
      detachBtn.onclick = () => {
        fnbState.activeBillIdForPos = null;
        fnbState.splitPartialContext = null;
        fnbState.selectedTableId = null;
        rerenderPosScreen();
      };
    }

    if (typeof safeIcons === "function") safeIcons();
  }

  function finalizePartialSplitBillPayment() {
    const ctx = fnbState.splitPartialContext;
    if (!ctx) return;
    const parentBill = fnbState.openBills.find((b) => b.id === ctx.parentBillId && b.status === "OPEN");
    fnbState.splitPartialContext = null;
    if (!parentBill) return;

    // Kurangi qty item yang sudah dibayar pada split bill parsial
    ctx.selectedItems.forEach((sel) => {
      const targetItem = parentBill.items_json[sel.idx];
      if (targetItem) {
        targetItem.qty = Math.max(0, Number(targetItem.qty) - Number(sel.qty));
      }
    });

    parentBill.items_json = parentBill.items_json.filter((it) => Number(it.qty) > 0);
    parentBill.updated_at = new Date().toISOString();

    if (parentBill.items_json.length === 0) {
      finalizePaidOpenBill(parentBill.id);
    } else {
      recalculateOpenBillTotals(parentBill);
      saveFnbLocalCache();
      syncFnbToCloud(parentBill, null);
      if (typeof showToast === "function") {
        showToast(`Split Bill lunas! Sisa pesanan Meja ${parentBill.table_number} tetap terbuka.`, "success");
      }
    }
  }

  function recalculateOpenBillTotals(bill) {
    if (!bill) return;
    const st = getCoreAppState();
    const taxRate = Number(st?.config?.taxPercent || 0) / 100;
    const serviceRate = Number(st?.config?.servicePercent || 0) / 100;

    const sub = (bill.items_json || []).reduce((sum, it) => {
      const discPct = Math.max(Number(it.promoPercent || 0), Number(it.manualDiscountPercent || 0));
      const netPrice = Number(it.price || 0) * (1 - discPct / 100);
      return sum + netPrice * Number(it.qty || 1);
    }, 0);

    bill.subtotal = Math.round(sub);
    bill.service_amount = Math.round(bill.subtotal * serviceRate);
    bill.tax_amount = Math.round((bill.subtotal + bill.service_amount) * taxRate);
    bill.grand_total = bill.subtotal + bill.service_amount + bill.tax_amount;
  }

  function finalizePaidOpenBill(billId) {
    const bill = fnbState.openBills.find((b) => b.id === billId);
    fnbState.activeBillIdForPos = null;
    fnbState.selectedTableId = null;
    if (!bill) return;

    bill.status = "PAID";
    bill.updated_at = new Date().toISOString();

    fnbState.tables.forEach((t) => {
      if (t.active_bill_id === billId || t.id === bill.table_id || (bill.merged_tables || []).includes(t.id)) {
        t.status = "KOSONG";
        t.active_bill_id = null;
        t.merged_into_table_id = null;
        t.updated_at = new Date().toISOString();
      }
    });

    saveFnbLocalCache();
    syncFnbToCloud(bill, null);
  }

  function postVoidSpoilageJournal(bill) {
    const st = getCoreAppState();
    if (!bill || !st || !Array.isArray(st.journals)) return;
    const totalCost = (bill.items_json || []).reduce(
      (sum, it) => sum + Number(it.cost || 0) * Number(it.qty || 1),
      0
    );
    if (totalCost <= 0) return;

    const ref = "JRN-VOID-" + bill.id;
    if (st.journals.some((j) => j.ref === ref)) return;

    st.journals.unshift({
      id: ref,
      ref,
      date: new Date().toISOString(),
      description: `Void / Spoilage Meja ${bill.table_number} (${bill.customer_name})`,
      entries: [
        { accountCode: "5205", accountName: "Beban Food Waste, Spoilage & Void Dapur", debit: totalCost, credit: 0 },
        { accountCode: "1301", accountName: "Persediaan Barang Dagang & Bahan Baku", debit: 0, credit: totalCost }
      ]
    });
    persistCoreStateToCloud();
  }

  function openSaveToTableModal() {
    const activeCart = getCoreCart();
    if (!activeCart.length) {
      if (typeof showToast === "function") showToast("Keranjang masih kosong!", "warning");
      return;
    }

    const availableTables = fnbState.tables.filter((t) => !t.merged_into_table_id);
    const activeBill = fnbState.openBills.find((b) => b.id === fnbState.activeBillIdForPos && b.status === "OPEN");
    const defaultTableId = activeBill?.table_id || fnbState.selectedTableId || availableTables[0]?.id || "";
    const defaultGuest = activeBill?.customer_name || "Tamu Meja";

    openModal(
      `
      <div class="p-6 space-y-4 text-xs">
        <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
          <h3 class="text-base font-extrabold">Simpan Pesanan ke Meja &amp; Kirim ke Dapur (KDS)</h3>
          <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">✕</button>
        </div>
        <div class="space-y-3">
          <div>
            <label class="block font-bold mb-1">Pilih Meja *</label>
            <select id="save-bill-table-select" class="w-full px-3 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-bold">
              ${availableTables
                .map(
                  (t) =>
                    `<option value="${t.id}" ${t.id === defaultTableId ? "selected" : ""}>Meja ${escapeHtml(
                      t.table_number
                    )} — ${escapeHtml(t.area_name)} (${t.status})</option>`
                )
                .join("")}
            </select>
          </div>
          <div class="grid grid-cols-2 gap-2.5">
            <div>
              <label class="block font-bold mb-1">Nama Tamu / Pemesan</label>
              <input type="text" id="save-bill-customer" value="${escapeHtml(
                defaultGuest
              )}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-bold" />
            </div>
            <div>
              <label class="block font-bold mb-1">Jumlah Tamu (Pax)</label>
              <input type="number" id="save-bill-pax" value="${
                activeBill?.pax || 2
              }" min="1" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono font-bold" />
            </div>
          </div>
          <div>
            <label class="block font-bold mb-1">Catatan Tambahan untuk Dapur / Bar (Opsional)</label>
            <input type="text" id="save-bill-kds-notes" placeholder="Contoh: Keluarkan minuman duluan..." class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900" />
          </div>
        </div>
        <div class="flex justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
          <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 font-bold">Batal</button>
          <button type="button" id="btn-confirm-save-bill-table" class="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-navy-950 font-extrabold shadow">
            Simpan &amp; Kirim ke KDS
          </button>
        </div>
      </div>
    `,
      "max-w-md"
    );

    document.getElementById("btn-confirm-save-bill-table")?.addEventListener("click", () => {
      const tableId = document.getElementById("save-bill-table-select")?.value;
      const table = fnbState.tables.find((t) => t.id === tableId);
      if (!table) return;

      const customerName = document.getElementById("save-bill-customer")?.value.trim() || `Tamu ${table.table_number}`;
      const pax = parseInt(document.getElementById("save-bill-pax")?.value || "2", 10) || 2;
      const kdsNotes = document.getElementById("save-bill-kds-notes")?.value.trim() || "";
      const now = new Date().toISOString();
      const tenantId = getFnbTenantId();
      const incomingItems = activeCart.map((c) => ({ ...c }));

      let bill =
        fnbState.openBills.find((b) => b.id === table.active_bill_id && b.status === "OPEN") ||
        fnbState.openBills.find((b) => b.id === fnbState.activeBillIdForPos && b.status === "OPEN");

      if (bill) {
        if (fnbState.activeBillIdForPos === bill.id) {
          bill.items_json = incomingItems;
        } else {
          incomingItems.forEach((inc) => {
            const ex = bill.items_json.find((x) => x.productId === inc.productId && (x.note || "") === (inc.note || ""));
            if (ex) ex.qty += inc.qty;
            else bill.items_json.push(inc);
          });
        }
        bill.customer_name = customerName;
        bill.pax = pax;
        bill.updated_at = now;
      } else {
        bill = {
          id: "BILL-" + Date.now(),
          tenant_id: tenantId,
          table_id: table.id,
          table_number: table.table_number,
          customer_name: customerName,
          pax,
          status: "OPEN",
          source: "POS",
          has_unread_qr_order: false,
          items_json: incomingItems,
          subtotal: 0,
          tax_amount: 0,
          service_amount: 0,
          grand_total: 0,
          merged_tables: [],
          opened_at: now,
          updated_at: now
        };
        fnbState.openBills.unshift(bill);
      }

      recalculateOpenBillTotals(bill);

      table.status = "TERISI";
      table.active_bill_id = bill.id;
      table.updated_at = now;

      const kdsTickets = createMultiStationKdsTickets({
        tenantId,
        billId: bill.id,
        tableNumber: table.table_number,
        orderType: table.area_name.toLowerCase().includes("take") ? "TAKE_AWAY" : "DINE_IN",
        items: incomingItems,
        notes: kdsNotes,
        now
      });

      kdsTickets.forEach((tkt) => fnbState.kdsOrders.unshift(tkt));

      setCoreCart([]);
      fnbState.activeBillIdForPos = null;
      fnbState.selectedTableId = null;

      saveFnbLocalCache();
      syncFnbToCloud(bill, null);
      const sb = getSupaClient();
      if (sb && kdsTickets.length) {
        sb.from("artur_kds_orders").upsert(kdsTickets, { onConflict: "id" }).then(() => {}).catch(() => {});
      }
      closeModal();
      rerenderPosScreen();

      if (typeof showToast === "function") {
        const stLabels = [...new Set(kdsTickets.map((t) => t.station))].join(" & ");
        showToast(`Pesanan Meja ${table.table_number} dikirim ke KDS (${stLabels})!`, "success");
      }
    });
  }

  // ==========================================================================
  // 6. HALAMAN DENAH MEJA, TRANSFER MEJA, MERGE TABLE & SPLIT BILL
  // ==========================================================================
  function renderTablesView(container) {
    if (!container) container = document.getElementById("module-container");
    if (!container) return;

    const areas = ["SEMUA", ...new Set(fnbState.tables.map((t) => t.area_name))];
    const filteredTables = fnbState.tables.filter((t) => {
      if (t.merged_into_table_id) return false;
      return fnbState.activeArea === "SEMUA" || t.area_name === fnbState.activeArea;
    });

    const totalTables = fnbState.tables.filter((t) => !t.merged_into_table_id).length;
    const occupiedCount = fnbState.tables.filter((t) => !t.merged_into_table_id && t.status !== "KOSONG").length;
    const emptyCount = totalTables - occupiedCount;

    container.innerHTML = `
      <div class="space-y-4">
        <div class="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h3 class="text-base font-extrabold flex items-center gap-2">
              <i data-lucide="utensils" class="w-5 h-5 text-amber-500"></i>
              <span>Manajemen Denah Meja &amp; Open Bill</span>
            </h3>
            <p class="text-xs text-slate-400 mt-0.5">Kelola status meja, pindah meja, gabung meja (Merge), Split Bill, dan QR Self-Order.</p>
          </div>
          <div class="flex flex-wrap items-center gap-2 text-xs">
            <span class="px-3 py-1.5 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 font-bold">Kosong: ${emptyCount}</span>
            <span class="px-3 py-1.5 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 font-bold">Terisi: ${occupiedCount}</span>
            <button type="button" id="btn-fnb-add-table" class="px-3.5 py-2 rounded-xl bg-navy-900 hover:bg-navy-800 text-cyanbrand-400 font-bold flex items-center gap-1.5 shadow-sm">
              <i data-lucide="plus" class="w-4 h-4"></i>
              <span>Tambah Meja</span>
            </button>
          </div>
        </div>

        <div class="flex items-center gap-2 overflow-x-auto pb-1">
          ${areas
            .map((area) => {
              const active = fnbState.activeArea === area;
              return `<button type="button" data-area="${escapeHtml(area)}" class="btn-filter-area px-3.5 py-1.5 rounded-xl text-xs font-bold shrink-0 transition ${
                active
                  ? "bg-amber-500 text-navy-950 shadow-sm"
                  : "bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800"
              }">${escapeHtml(area)}</button>`;
            })
            .join("")}
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          ${filteredTables
            .map((table) => {
              const bill = fnbState.openBills.find(
                (b) =>
                  b.status === "OPEN" &&
                  (b.id === table.active_bill_id ||
                    b.table_id === table.id ||
                    String(b.table_number || "").trim().toUpperCase() === String(table.table_number || "").trim().toUpperCase())
              );
              const isOccupied = (table.status !== "KOSONG" || Boolean(bill)) && Boolean(bill);
              const isWaitingBill = table.status === "MENUNGGU_BILL";
              const durationMin = bill
                ? Math.max(1, Math.floor((Date.now() - new Date(bill.opened_at).getTime()) / 60000))
                : 0;
              const mergedNames =
                bill && bill.merged_tables && bill.merged_tables.length > 0
                  ? bill.merged_tables
                      .map((mid) => fnbState.tables.find((x) => x.id === mid)?.table_number || "")
                      .filter(Boolean)
                      .join(", ")
                  : "";

              return `
              <div class="rounded-2xl border-2 p-4 flex flex-col justify-between transition shadow-xs ${
                isWaitingBill
                  ? "bg-rose-500/10 border-rose-500 animate-pulse"
                  : isOccupied
                  ? "bg-amber-500/5 border-amber-500/60"
                  : "bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-emerald-500/60"
              }">
                <div>
                  <div class="flex items-start justify-between gap-2">
                    <div>
                      <span class="text-[10px] font-bold uppercase tracking-wider text-slate-400">${escapeHtml(table.area_name)}</span>
                      <h4 class="text-xl font-black flex items-center gap-1.5">
                        ${escapeHtml(table.table_number)}
                        ${
                          mergedNames
                            ? `<span class="text-[10px] font-bold px-2 py-0.5 rounded bg-purple-500/20 text-purple-600 dark:text-purple-300">+ ${escapeHtml(mergedNames)}</span>`
                            : ""
                        }
                      </h4>
                    </div>
                    <span class="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold ${
                      isWaitingBill
                        ? "bg-rose-600 text-white"
                        : isOccupied
                        ? "bg-amber-500 text-navy-950"
                        : "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                    }">
                      ${isWaitingBill ? "MINTA BILL!" : isOccupied ? "TERISI" : "KOSONG"}
                    </span>
                  </div>

                  ${
                    bill && bill.has_unread_qr_order
                      ? `<div class="mt-2 px-2.5 py-1.5 rounded-xl bg-rose-600 text-white text-[11px] font-bold flex items-center gap-1.5 animate-pulse">
                          <i data-lucide="qr-code" class="w-3.5 h-3.5"></i>
                          <span>Pesanan Baru dari QR Meja!</span>
                        </div>`
                      : ""
                  }

                  <div class="mt-3 text-xs space-y-1">
                    ${
                      isOccupied
                        ? `
                      <div class="flex justify-between text-slate-500"><span>Tamu:</span> <b class="text-slate-800 dark:text-slate-200">${escapeHtml(bill.customer_name)} (${bill.pax} pax)</b></div>
                      <div class="flex justify-between text-slate-500"><span>Durasi:</span> <b class="text-slate-800 dark:text-slate-200">${durationMin} menit</b></div>
                      <div class="flex justify-between text-slate-500"><span>Menu:</span> <b class="text-slate-800 dark:text-slate-200">${bill.items_json.reduce((s, i) => s + i.qty, 0)} item</b></div>
                      <div class="pt-2 mt-2 border-t border-amber-500/20 flex justify-between text-sm font-black text-amber-600 dark:text-amber-400">
                        <span>Total Bill:</span>
                        <span class="font-mono">${formatRp(bill.grand_total)}</span>
                      </div>
                    `
                        : `
                      <div class="py-5 text-center text-slate-400">
                        <p class="text-xs font-medium">Kapasitas ${table.capacity} Kursi</p>
                      </div>
                    `
                    }
                  </div>
                </div>

                <div class="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-col gap-1.5">
                  ${
                    isOccupied
                      ? `
                    <div class="grid grid-cols-2 gap-1.5">
                      <button type="button" onclick="window.fnbActions.checkoutBill('${bill.id}')" class="py-2 px-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold">
                        Bayar / Kasir
                      </button>
                      <button type="button" onclick="window.fnbActions.openBillDetailModal('${bill.id}')" class="py-2 px-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-xs font-bold">
                        Detail / Split
                      </button>
                    </div>
                  `
                      : `
                    <button type="button" onclick="window.fnbActions.startOrderAtTable('${table.id}')" class="w-full py-2 px-3 rounded-xl bg-navy-900 hover:bg-navy-800 text-cyanbrand-400 text-xs font-extrabold">
                      + Buka Pesanan Meja
                    </button>
                  `
                  }
                  <button type="button" onclick="window.fnbActions.showTableQrModal('${table.id}')" class="w-full py-1.5 px-2 rounded-lg text-[11px] font-semibold text-slate-400 hover:text-amber-500 flex items-center justify-center gap-1">
                    <i data-lucide="qr-code" class="w-3.5 h-3.5"></i>
                    <span>QR Self-Order Meja</span>
                  </button>
                </div>
              </div>`;
            })
            .join("")}
        </div>
      </div>
    `;

    container.querySelectorAll(".btn-filter-area").forEach((btn) => {
      btn.onclick = () => {
        fnbState.activeArea = btn.getAttribute("data-area");
        renderTablesView(container);
        if (typeof safeIcons === "function") safeIcons();
      };
    });

    const addBtn = document.getElementById("btn-fnb-add-table");
    if (addBtn) addBtn.onclick = openAddTableModal;
  }

  function openAddTableModal() {
    openModal(
      `
      <div class="p-6 space-y-4 text-xs">
        <div class="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
          <h3 class="text-base font-extrabold">Tambah Meja Baru</h3>
          <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">✕</button>
        </div>
        <div class="space-y-3">
          <div>
            <label class="block font-bold mb-1">Nomor / Nama Meja *</label>
            <input type="text" id="new-table-number" class="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-bold" placeholder="Contoh: M-05 atau VIP-2">
          </div>
          <div>
            <label class="block font-bold mb-1">Area / Zona</label>
            <input type="text" id="new-table-area" value="Indoor AC" class="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800">
          </div>
          <div>
            <label class="block font-bold mb-1">Kapasitas Kursi</label>
            <input type="number" id="new-table-cap" value="4" min="1" class="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono font-bold">
          </div>
        </div>
        <div class="flex justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
          <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 font-bold">Batal</button>
          <button type="button" id="btn-save-new-table" class="px-5 py-2 rounded-xl bg-amber-500 text-navy-950 font-extrabold">Simpan Meja</button>
        </div>
      </div>
    `,
      "max-w-md"
    );

    document.getElementById("btn-save-new-table").onclick = () => {
      const num = document.getElementById("new-table-number").value.trim();
      const area = document.getElementById("new-table-area").value.trim() || "Main Dining";
      const cap = parseInt(document.getElementById("new-table-cap").value, 10) || 4;
      if (!num) return;

      const newTbl = {
        id: "TBL-" + Date.now(),
        tenant_id: getFnbTenantId(),
        table_number: num,
        area_name: area,
        capacity: cap,
        status: "KOSONG",
        active_bill_id: null,
        merged_into_table_id: null,
        updated_at: new Date().toISOString()
      };
      fnbState.tables.push(newTbl);
      saveFnbLocalCache();
      syncTablesToCloud([newTbl]);
      closeModal();
      renderTablesView();
    };
  }

  window.fnbActions = {
    startOrderAtTable(tableId) {
      fnbState.selectedTableId = tableId;
      fnbState.activeBillIdForPos = null;
      navigatePosTab("pos");
      const tbl = fnbState.tables.find((t) => t.id === tableId);
      if (tbl && typeof showToast === "function") {
        showToast(`Pilih menu untuk Meja ${tbl.table_number}, lalu klik "Simpan ke Meja / KDS"`, "info");
      }
    },

    checkoutBill(billId) {
      const bill = fnbState.openBills.find((b) => b.id === billId && b.status === "OPEN");
      if (!bill) return;

      bill.has_unread_qr_order = false;
      saveFnbLocalCache();

      const mappedItems = (bill.items_json || []).map((item) => ({
        productId: item.productId,
        sku: item.sku || "FNB",
        name: item.name,
        price: Number(item.price) || 0,
        cost: Number(item.cost) || 0,
        qty: Number(item.qty) || 1,
        promoPercent: Number(item.promoPercent) || 0,
        manualDiscountPercent: Number(item.manualDiscountPercent) || 0,
        note: item.note || ""
      }));

      setCoreCart(mappedItems);

      try {
        if (typeof cartCustomerName !== "undefined") {
          cartCustomerName = `Meja ${bill.table_number} - ${bill.customer_name}`;
        }
      } catch (e) {}

      fnbState.activeBillIdForPos = bill.id;
      fnbState.splitPartialContext = null;
      fnbState.selectedTableId = bill.table_id;

      navigatePosTab("pos");
      if (typeof showToast === "function") {
        showToast(`Open Bill Meja ${bill.table_number} dimuat ke Kasir. Silakan klik "Bayar & Cetak Struk"!`, "success");
      }
    },

    openSplitByItemModal(billId) {
      const bill = fnbState.openBills.find((b) => b.id === billId && b.status === "OPEN");
      if (!bill) return;

      openModal(
        `
        <div class="p-6 max-h-[90vh] overflow-y-auto space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <div>
              <span class="px-2 py-0.5 rounded bg-sky-500/20 text-sky-600 dark:text-sky-300 font-extrabold text-[10px]">SPLIT BILL PER ITEM</span>
              <h3 class="text-base font-black mt-1">Pilih Menu yang Dibayar Terpisah • Meja ${escapeHtml(bill.table_number)}</h3>
            </div>
            <button type="button" onclick="window.fnbActions.openBillDetailModal('${bill.id}')" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">✕</button>
          </div>

          <p class="text-slate-500">Centang dan atur jumlah (Qty) menu yang akan dibayar sekarang. Sisa menu yang tidak dipilih akan tetap tersimpan di tagihan Meja ${escapeHtml(
            bill.table_number
          )}.</p>

          <div class="divide-y divide-slate-200 dark:divide-slate-700 border border-slate-200 dark:border-slate-700 rounded-2xl overflow-hidden">
            ${bill.items_json
              .map(
                (it, idx) => `
              <div class="p-3.5 flex items-center justify-between gap-3 bg-white dark:bg-slate-900">
                <label class="flex items-center gap-3 cursor-pointer flex-1 min-w-0">
                  <input type="checkbox" class="split-item-chk w-4 h-4 accent-sky-600" data-idx="${idx}" data-price="${it.price}" />
                  <div class="truncate">
                    <div class="font-extrabold text-sm truncate">${escapeHtml(it.name)}</div>
                    <div class="text-slate-400 font-mono">${formatRp(it.price)} / pcs (Tersedia: ${it.qty})</div>
                  </div>
                </label>
                <div class="flex items-center gap-2 shrink-0">
                  <span class="text-[11px] font-bold text-slate-400">Qty Bayar:</span>
                  <input type="number" min="1" max="${it.qty}" value="${it.qty}" class="split-item-qty w-16 px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-800 font-mono font-black text-center" data-idx="${idx}" />
                </div>
              </div>`
              )
              .join("")}
          </div>

          <div class="p-4 rounded-2xl bg-sky-500/10 border border-sky-500/30 flex items-center justify-between">
            <span class="font-extrabold text-sky-800 dark:text-sky-200">Subtotal Item Dipilih:</span>
            <span id="split-by-item-total" class="text-lg font-black font-mono text-sky-600 dark:text-sky-300">Rp 0</span>
          </div>

          <div class="flex justify-end gap-2 pt-2">
            <button type="button" onclick="window.fnbActions.openBillDetailModal('${bill.id}')" class="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 font-bold">Kembali</button>
            <button type="button" id="btn-confirm-split-by-item" class="px-5 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-extrabold shadow-lg">
              Bayar Item Terpilih di Kasir →
            </button>
          </div>
        </div>
      `,
        "max-w-xl"
      );

      const recalcSplitSelection = () => {
        let sum = 0;
        document.querySelectorAll(".split-item-chk").forEach((chk) => {
          if (!chk.checked) return;
          const idx = Number(chk.dataset.idx);
          const price = Number(chk.dataset.price || 0);
          const qtyInp = document.querySelector(`.split-item-qty[data-idx="${idx}"]`);
          const maxQ = Number(bill.items_json[idx]?.qty || 1);
          const q = Math.max(1, Math.min(maxQ, parseInt(qtyInp?.value || "1", 10)));
          if (qtyInp) qtyInp.value = q;
          sum += price * q;
        });
        const totalEl = document.getElementById("split-by-item-total");
        if (totalEl) totalEl.textContent = formatRp(sum);
      };

      document.querySelectorAll(".split-item-chk, .split-item-qty").forEach((el) => {
        el.addEventListener("change", recalcSplitSelection);
        el.addEventListener("input", recalcSplitSelection);
      });

      document.getElementById("btn-confirm-split-by-item")?.addEventListener("click", () => {
        const selectedItems = [];
        const cartSlice = [];

        document.querySelectorAll(".split-item-chk").forEach((chk) => {
          if (!chk.checked) return;
          const idx = Number(chk.dataset.idx);
          const origItem = bill.items_json[idx];
          if (!origItem) return;
          const qtyInp = document.querySelector(`.split-item-qty[data-idx="${idx}"]`);
          const payQty = Math.max(1, Math.min(Number(origItem.qty), parseInt(qtyInp?.value || "1", 10)));

          selectedItems.push({ idx, qty: payQty });
          cartSlice.push({
            productId: origItem.productId,
            sku: origItem.sku || "FNB",
            name: origItem.name,
            price: Number(origItem.price) || 0,
            cost: Number(origItem.cost) || 0,
            qty: payQty,
            promoPercent: Number(origItem.promoPercent) || 0,
            manualDiscountPercent: Number(origItem.manualDiscountPercent) || 0,
            note: origItem.note || ""
          });
        });

        if (!cartSlice.length) {
          if (typeof showToast === "function") showToast("Pilih minimal 1 menu untuk Split Bill!", "warning");
          return;
        }

        setCoreCart(cartSlice);
        fnbState.activeBillIdForPos = null;
        fnbState.splitPartialContext = { parentBillId: bill.id, selectedItems };
        fnbState.selectedTableId = bill.table_id;

        try {
          if (typeof cartCustomerName !== "undefined") {
            cartCustomerName = `Split Meja ${bill.table_number} - ${bill.customer_name}`;
          }
        } catch (e) {}

        closeModal();
        navigatePosTab("pos");
        if (typeof showToast === "function") {
          showToast(`Item Split Bill Meja ${bill.table_number} siap dibayar di Kasir!`, "info");
        }
      });
    },

    openBillDetailModal(billId) {
      const bill = fnbState.openBills.find((b) => b.id === billId && b.status === "OPEN");
      if (!bill) return;

      bill.has_unread_qr_order = false;
      const hostTbl = fnbState.tables.find((t) => t.id === bill.table_id);
      if (hostTbl && hostTbl.status === "MENUNGGU_BILL") {
        hostTbl.status = "TERISI";
      }
      saveFnbLocalCache();

      const emptyTables = fnbState.tables.filter(
        (t) => t.status === "KOSONG" && !t.merged_into_table_id && t.id !== bill.table_id
      );

      openModal(
        `
        <div class="p-6 max-h-[90vh] overflow-y-auto space-y-4 text-xs">
          <div class="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
            <div>
              <h3 class="text-base font-extrabold">Open Bill Meja ${escapeHtml(bill.table_number)} • ${escapeHtml(bill.customer_name)}</h3>
              <p class="text-[11px] text-slate-400">Sumber: ${bill.source === "QR_SELF_ORDER" ? "QR Self-Order Pelanggan" : "Kasir POS"}</p>
            </div>
            <button type="button" onclick="closeModal(); renderTablesView();" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">✕</button>
          </div>

          <div class="space-y-2">
            <div class="font-bold uppercase text-[10px] text-slate-400">Rincian Menu Dipesan</div>
            <div class="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl overflow-hidden">
              ${bill.items_json
                .map(
                  (it, idx) => `
                <div class="p-3 flex items-center justify-between gap-2">
                  <div>
                    <div class="font-bold">${escapeHtml(it.name)}</div>
                    ${it.note ? `<div class="text-[11px] text-amber-500">Catatan: ${escapeHtml(it.note)}</div>` : ""}
                    <div class="text-slate-400 font-mono">${formatRp(it.price)} x ${it.qty}</div>
                  </div>
                  <div class="flex items-center gap-3">
                    <span class="font-mono font-extrabold">${formatRp(it.price * it.qty)}</span>
                    <button type="button" onclick="window.fnbActions.removeBillItem('${bill.id}', ${idx})" class="text-rose-500 hover:text-rose-600 font-bold" title="Hapus Item">✕</button>
                  </div>
                </div>`
                )
                .join("")}
            </div>
          </div>

          <div class="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-1">
            <div class="flex justify-between text-slate-500"><span>Subtotal</span><span class="font-mono">${formatRp(bill.subtotal)}</span></div>
            <div class="flex justify-between text-slate-500"><span>Service Charge</span><span class="font-mono">${formatRp(bill.service_amount)}</span></div>
            <div class="flex justify-between text-slate-500"><span>Pajak (PB1/PPN)</span><span class="font-mono">${formatRp(bill.tax_amount)}</span></div>
            <div class="flex justify-between text-sm font-black pt-1.5 border-t border-slate-200 dark:border-slate-700">
              <span>Grand Total</span><span class="font-mono text-amber-500">${formatRp(bill.grand_total)}</span>
            </div>
          </div>

          <div class="grid grid-cols-1 md:grid-cols-3 gap-2.5">
            <!-- Pindah Meja -->
            <div class="p-3 rounded-xl border border-amber-500/30 bg-amber-500/5 space-y-2">
              <div class="font-bold text-amber-600 dark:text-amber-300">Pindah Meja (Transfer)</div>
              <select id="fnb-transfer-table-select" class="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
                <option value="">-- Meja Tujuan --</option>
                ${emptyTables.map((t) => `<option value="${t.id}">Meja ${escapeHtml(t.table_number)}</option>`).join("")}
              </select>
              <button type="button" onclick="window.fnbActions.transferTable('${bill.id}')" class="w-full py-1.5 rounded-lg bg-amber-500 text-navy-950 font-extrabold">Pindahkan</button>
            </div>

            <!-- Gabung Meja -->
            <div class="p-3 rounded-xl border border-purple-500/30 bg-purple-500/5 space-y-2">
              <div class="font-bold text-purple-600 dark:text-purple-300">Gabung Meja (Merge)</div>
              <select id="fnb-merge-table-select" class="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
                <option value="">-- Meja Tambahan --</option>
                ${emptyTables.map((t) => `<option value="${t.id}">Meja ${escapeHtml(t.table_number)}</option>`).join("")}
              </select>
              <button type="button" onclick="window.fnbActions.mergeTable('${bill.id}')" class="w-full py-1.5 rounded-lg bg-purple-600 text-white font-bold">Gabungkan</button>
            </div>

            <!-- Split Bill -->
            <div class="p-3 rounded-xl border border-sky-500/30 bg-sky-500/5 space-y-2">
              <div class="font-bold text-sky-600 dark:text-sky-300">Split Bill (Pisah Tagihan)</div>
              <div class="flex gap-1.5">
                <input type="number" id="fnb-split-pax" min="2" max="20" value="2" class="w-14 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono font-bold">
                <button type="button" onclick="window.fnbActions.calculateSplitEqual('${bill.id}')" class="flex-1 py-1.5 rounded-lg bg-slate-200 dark:bg-slate-800 font-bold">Bagi Rata</button>
              </div>
              <button type="button" onclick="window.fnbActions.openSplitByItemModal('${bill.id}')" class="w-full py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-extrabold">
                Split Per Item →
              </button>
              <p id="fnb-split-result" class="text-[10px] font-bold text-sky-500"></p>
            </div>
          </div>

          <div class="flex flex-wrap justify-between gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
            <button type="button" onclick="window.fnbActions.voidOpenBill('${bill.id}')" class="px-3.5 py-2 rounded-xl font-bold text-rose-500 hover:bg-rose-500/10 border border-rose-500/30">
              Kosongkan Meja
            </button>
            <button type="button" onclick="closeModal(); window.fnbActions.checkoutBill('${bill.id}');" class="px-5 py-2 rounded-xl font-extrabold bg-emerald-600 hover:bg-emerald-500 text-white shadow">
              Lanjut Bayar di Kasir
            </button>
          </div>
        </div>
      `,
        "max-w-2xl"
      );
    },

    removeBillItem(billId, idx) {
      const bill = fnbState.openBills.find((b) => b.id === billId);
      if (!bill) return;
      bill.items_json.splice(idx, 1);
      recalculateOpenBillTotals(bill);
      bill.updated_at = new Date().toISOString();
      saveFnbLocalCache();
      syncFnbToCloud(bill, null);
      this.openBillDetailModal(billId);
    },

    transferTable(billId) {
      const targetTableId = document.getElementById("fnb-transfer-table-select")?.value;
      if (!targetTableId) return;
      const bill = fnbState.openBills.find((b) => b.id === billId);
      const oldTable = fnbState.tables.find((t) => t.id === bill?.table_id);
      const newTable = fnbState.tables.find((t) => t.id === targetTableId);
      if (!bill || !newTable) return;

      if (oldTable) {
        oldTable.status = "KOSONG";
        oldTable.active_bill_id = null;
        oldTable.updated_at = new Date().toISOString();
      }

      newTable.status = "TERISI";
      newTable.active_bill_id = bill.id;
      newTable.updated_at = new Date().toISOString();

      bill.table_id = newTable.id;
      bill.table_number = newTable.table_number;
      bill.updated_at = new Date().toISOString();

      saveFnbLocalCache();
      syncFnbToCloud(bill, null);
      closeModal();
      renderTablesView();
      if (typeof showToast === "function") {
        showToast(`Bill berhasil dipindahkan ke Meja ${newTable.table_number}!`, "success");
      }
    },

    mergeTable(billId) {
      const targetTableId = document.getElementById("fnb-merge-table-select")?.value;
      if (!targetTableId) return;
      const bill = fnbState.openBills.find((b) => b.id === billId);
      const targetTable = fnbState.tables.find((t) => t.id === targetTableId);
      if (!bill || !targetTable) return;

      targetTable.status = "TERISI";
      targetTable.merged_into_table_id = bill.table_id;
      targetTable.active_bill_id = bill.id;
      targetTable.updated_at = new Date().toISOString();

      bill.merged_tables = bill.merged_tables || [];
      if (!bill.merged_tables.includes(targetTable.id)) {
        bill.merged_tables.push(targetTable.id);
      }
      bill.updated_at = new Date().toISOString();

      saveFnbLocalCache();
      syncFnbToCloud(bill, null);
      this.openBillDetailModal(billId);
    },

    calculateSplitEqual(billId) {
      const bill = fnbState.openBills.find((b) => b.id === billId);
      const pax = parseInt(document.getElementById("fnb-split-pax").value, 10) || 2;
      if (!bill || pax < 2) return;
      const perPerson = Math.ceil(bill.grand_total / pax);
      document.getElementById("fnb-split-result").textContent = `${pax} Pax = ${formatRp(perPerson)} / org`;
    },

    voidOpenBill(billId) {
      const bill = fnbState.openBills.find(b => b.id === billId);
      if (!bill) return;
      bill.status = 'VOID';
      bill.updated_at = new Date().toISOString();

      // Catat jurnal beban Food Waste jika bahan baku sudah terlanjur diproses dapur
      postVoidSpoilageJournal(bill);

      fnbState.tables.forEach(t => {
        if (t.active_bill_id === billId || t.id === bill.table_id || (bill.merged_tables || []).includes(t.id)) {
          t.status = 'KOSONG';
          t.active_bill_id = null;
          t.merged_into_table_id = null;
          t.updated_at = new Date().toISOString();
        }
      });

      saveFnbLocalCache();
      syncFnbToCloud(bill, null);
      closeModal();
      renderTablesView();
    },

    showTableQrModal(tableId) {
      const table = fnbState.tables.find((t) => t.id === tableId);
      if (!table) return;
      const baseUrl = window.location.origin + window.location.pathname;
      const qrUrl = `${baseUrl}?mode=qr&tenant=${encodeURIComponent(getFnbTenantId())}&table=${encodeURIComponent(
        table.table_number
      )}`;
      const qrImageApi = `https://api.qrserver.com/v1/create-qr-code/?size=220x220&data=${encodeURIComponent(qrUrl)}`;

      openModal(
        `
        <div class="p-6 text-center space-y-4">
          <div class="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
            <h3 class="text-sm font-extrabold">QR Self-Order • Meja ${escapeHtml(table.table_number)}</h3>
            <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">✕</button>
          </div>
          <div class="inline-block p-3 bg-white rounded-2xl border-2 border-slate-200 shadow-xs">
            <img src="${qrImageApi}" alt="QR Meja" class="w-48 h-48 mx-auto">
          </div>
          <div>
            <p class="text-sm font-bold">Scan untuk Pesan Menu Mandiri</p>
            <p class="text-xs text-slate-400 mt-1">Pelanggan melihat katalog menu lengkap dengan foto, pilih add-on, dan memanggil pelayan dari HP.</p>
          </div>
          <div class="flex gap-2">
            <a href="${qrUrl}" target="_blank" class="flex-1 py-2.5 px-3 rounded-xl bg-amber-500 text-navy-950 text-xs font-extrabold">
              Simulasi HP Tamu
            </a>
            <button type="button" onclick="window.print()" class="py-2.5 px-4 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold">
              Cetak
            </button>
          </div>
        </div>
      `,
        "max-w-sm"
      );
    }
  };

  // ==========================================================================
  // 7. KITCHEN DISPLAY SYSTEM (KDS) REAL-TIME + STANDALONE TABLET MODE
  // ==========================================================================
  function renderKdsView(container) {
    if (!container) container = document.getElementById("module-container");
    if (!container) return;

    const tenantId = getFnbTenantId();
    const baseUrl = window.location.origin + window.location.pathname;
    const stationFilter = fnbState.kdsStationFilter || "ALL";
    const standaloneKdsUrl =
      stationFilter === "ALL"
        ? `${baseUrl}?kds_tenant=${encodeURIComponent(tenantId)}`
        : `${baseUrl}?kds_tenant=${encodeURIComponent(tenantId)}&station=${encodeURIComponent(stationFilter)}`;

    const activeOrders = fnbState.kdsOrders.filter((o) => {
      if (o.status === "SELESAI") return false;
      if (stationFilter === "ALL") return true;
      return (o.station || "KITCHEN").toUpperCase() === stationFilter;
    });
    const completedOrders = fnbState.kdsOrders.filter((o) => o.status === "SELESAI").slice(0, 8);

    const stationsList = [
      { id: "ALL", label: "Semua Stasiun" },
      { id: "KITCHEN", label: "🍳 Kitchen (Dapur)" },
      { id: "BAR", label: "🍹 Bar / Barista" },
      { id: "PASTRY", label: "🥐 Pastry / Dessert" }
    ];

    container.innerHTML = `
      <div class="space-y-4">
        <div class="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h3 class="text-base font-extrabold flex items-center gap-2">
              <i data-lucide="flame" class="w-5 h-5 text-rose-500"></i>
              <span>Multi-Station Kitchen Display System (KDS)</span>
            </h3>
            <p class="text-xs text-slate-400 mt-0.5">Tiket pesanan otomatis terpisah ke stasiun Kitchen, Barista, dan Pastry.</p>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <span class="px-3.5 py-1.5 rounded-xl bg-rose-500/15 text-rose-600 dark:text-rose-400 text-xs font-extrabold">
              Antrian (${stationFilter}): ${activeOrders.length} Tiket
            </span>
            <a href="${standaloneKdsUrl}" target="_blank" class="px-3.5 py-1.5 rounded-xl bg-navy-900 text-cyanbrand-400 text-xs font-bold">
              Buka Tablet ${stationFilter} ↗
            </a>
          </div>
        </div>

        <!-- Filter Stasiun KDS -->
        <div class="flex items-center gap-2 overflow-x-auto pb-1">
          ${stationsList
            .map((stItem) => {
              const isAct = stationFilter === stItem.id;
              return `<button type="button" onclick="window.kdsActions.setStationFilter('${stItem.id}')" class="px-3.5 py-1.5 rounded-xl text-xs font-extrabold shrink-0 transition ${
                isAct
                  ? "bg-rose-600 text-white shadow"
                  : "bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800"
              }">${stItem.label}</button>`;
            })
            .join("")}
        </div>

        ${
          activeOrders.length === 0
            ? `
          <div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-12 text-center">
            <i data-lucide="check-circle-2" class="w-10 h-10 text-emerald-500 mx-auto mb-2 opacity-60"></i>
            <h4 class="text-sm font-bold">Tidak Ada Antrian Pesanan di Dapur</h4>
            <p class="text-xs text-slate-400 mt-1">Pesanan baru dari Kasir maupun QR Meja akan muncul otomatis di layar ini.</p>
          </div>
        `
            : `
          <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            ${activeOrders.map((ticket) => buildKdsTicketHtml(ticket)).join("")}
          </div>
        `
        }

        ${
          completedOrders.length > 0
            ? `
          <div class="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800">
            <h4 class="text-xs font-bold uppercase tracking-wider text-slate-400 mb-3">Baru Saja Selesai Disajikan</h4>
            <div class="flex flex-wrap gap-2">
              ${completedOrders
                .map(
                  (c) => `
                <span class="px-3 py-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                  Meja ${escapeHtml(c.table_number)} (${escapeHtml(c.order_number)})
                </span>`
                )
                .join("")}
            </div>
          </div>
        `
            : ""
        }
      </div>
    `;
  }

  function buildKdsTicketHtml(ticket) {
    const elapsedSec = Math.max(0, Math.floor((Date.now() - new Date(ticket.created_at).getTime()) / 1000));
    const mins = String(Math.floor(elapsedSec / 60)).padStart(2, "0");
    const secs = String(elapsedSec % 60).padStart(2, "0");
    const isOverdue = elapsedSec >= (ticket.target_minutes || 12) * 60;
    const isCooking = ticket.status === "DIMASAK";

    return `
      <div class="rounded-2xl border-2 overflow-hidden flex flex-col justify-between bg-white dark:bg-slate-900 shadow-sm ${
        isOverdue ? "border-rose-500" : isCooking ? "border-amber-400" : "border-slate-300 dark:border-slate-700"
      }">
        <div>
          <div class="px-4 py-3 flex items-center justify-between ${
            isOverdue ? "bg-rose-600 text-white" : isCooking ? "bg-amber-500 text-navy-950" : "bg-navy-900 text-white"
          }">
            <div>
              <div class="flex items-center gap-1.5">
                <span class="text-[10px] font-bold opacity-85">${escapeHtml(ticket.order_number)} • ${escapeHtml(ticket.order_type)}</span>
                <span class="px-1.5 py-0.5 rounded bg-white/20 text-[9px] font-black uppercase">${escapeHtml(ticket.station || "KITCHEN")}</span>
              </div>
              <h4 class="text-lg font-black">Meja ${escapeHtml(ticket.table_number)}</h4>
            </div>
            <span class="kds-live-clock px-2.5 py-1 rounded-lg bg-black/20 text-xs font-mono font-black" data-created="${ticket.created_at}">
              ${mins}:${secs}
            </span>
          </div>

          ${
            ticket.notes
              ? `<div class="px-4 py-2 bg-amber-500/15 border-b border-amber-500/20 text-xs font-bold text-amber-700 dark:text-amber-300">
                  Catatan: ${escapeHtml(ticket.notes)}
                </div>`
              : ""
          }

          <div class="p-4 divide-y divide-slate-100 dark:divide-slate-800">
            ${(ticket.items_json || [])
              .map(
                (it) => `
              <div class="py-2 first:pt-0 last:pb-0">
                <p class="text-sm font-bold"><span class="text-rose-500 font-black">${it.qty}x</span> ${escapeHtml(it.name)}</p>
                ${it.note ? `<p class="text-xs text-amber-500 font-medium">+ ${escapeHtml(it.note)}</p>` : ""}
              </div>`
              )
              .join("")}
          </div>
        </div>

        <div class="p-3 bg-slate-50 dark:bg-slate-800/60 border-t border-slate-100 dark:border-slate-800">
          ${
            ticket.status === "ANTRI"
              ? `<button type="button" onclick="window.kdsActions.updateStatus('${ticket.id}', 'DIMASAK')" class="w-full py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-navy-950 text-xs font-black uppercase tracking-wide">
                  Mulai Masak
                </button>`
              : `<button type="button" onclick="window.kdsActions.updateStatus('${ticket.id}', 'SELESAI')" class="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black uppercase tracking-wide">
                  Selesai / Siap Saji
                </button>`
          }
        </div>
      </div>
    `;
  }

  window.kdsActions = {
    setStationFilter(stationId) {
      fnbState.kdsStationFilter = stationId || "ALL";
      renderKdsView();
      if (typeof safeIcons === "function") safeIcons();
    },

    updateStatus(kdsId, newStatus) {
      const ticket = fnbState.kdsOrders.find((k) => k.id === kdsId);
      if (!ticket) return;
      ticket.status = newStatus;
      if (newStatus === "DIMASAK") ticket.started_at = new Date().toISOString();
      if (newStatus === "SELESAI") ticket.completed_at = new Date().toISOString();

      saveFnbLocalCache();
      syncFnbToCloud(null, ticket);

      if (document.getElementById("standalone-kds-root")) {
        renderStandaloneKdsBoard();
      } else {
        renderKdsView();
      }
    }
  };

  function startKdsLiveTimer() {
    if (fnbState.kdsTimerInterval) clearInterval(fnbState.kdsTimerInterval);
    fnbState.kdsTimerInterval = setInterval(() => {
      document.querySelectorAll(".kds-live-clock").forEach((el) => {
        const created = new Date(el.dataset.created).getTime();
        if (!created) return;
        const sec = Math.max(0, Math.floor((Date.now() - created) / 1000));
        const m = String(Math.floor(sec / 60)).padStart(2, "0");
        const s = String(sec % 60).padStart(2, "0");
        el.textContent = `${m}:${s}`;
      });
    }, 1000);
  }

  async function launchStandaloneKdsScreen(tenantId, stationFilter) {
    ["login-screen", "license-lock-screen", "main-app"].forEach((id) => {
      document.getElementById(id)?.classList.add("hidden");
    });

    fnbState.kdsStationFilter = (stationFilter || "ALL").toUpperCase();

    let root = document.getElementById("standalone-kds-root");
    if (!root) {
      root = document.createElement("div");
      root.id = "standalone-kds-root";
      root.className = "min-h-screen bg-slate-950 text-white p-4 md:p-6";
      document.body.appendChild(root);
    }

    await pullFnbFromCloud(tenantId);
    startKdsLiveTimer();

    const sb = getSupaClient();
    if (sb) {
      try {
        sb.channel("standalone-kds-" + tenantId)
          .on(
            "postgres_changes",
            { event: "*", schema: "public", table: "artur_kds_orders", filter: `tenant_id=eq.${tenantId}` },
            async () => {
              playFnbNotificationBell();
              await pullFnbFromCloud(tenantId);
              renderStandaloneKdsBoard();
            }
          )
          .subscribe();
      } catch (e) {}
    }

    renderStandaloneKdsBoard();
  }

  function renderStandaloneKdsBoard() {
    const root = document.getElementById("standalone-kds-root");
    if (!root) return;
    const stationFilter = fnbState.kdsStationFilter || "ALL";
    const activeOrders = fnbState.kdsOrders.filter((o) => {
      if (o.status === "SELESAI") return false;
      if (stationFilter === "ALL") return true;
      return (o.station || "KITCHEN").toUpperCase() === stationFilter;
    });

    root.innerHTML = `
      <div class="max-w-7xl mx-auto space-y-5">
        <div class="flex flex-wrap items-center justify-between gap-3 bg-navy-900 border border-cyanbrand-500/30 px-5 py-4 rounded-3xl">
          <div>
            <span class="text-[10px] font-mono text-cyanbrand-400">ARTUR POS • STANDALONE TABLET DISPLAY (${escapeHtml(stationFilter)})</span>
            <h1 class="text-xl font-black">Layar Antrian ${stationFilter === "BAR" ? "Barista & Minuman" : stationFilter === "PASTRY" ? "Pastry & Dessert" : "Dapur & Barista"}</h1>
          </div>
          <div class="px-4 py-2 rounded-2xl bg-cyanbrand-500/20 text-cyanbrand-300 font-black text-sm">
            ${activeOrders.length} Pesanan Aktif
          </div>
        </div>
        <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 text-slate-900">
          ${
            activeOrders.length
              ? activeOrders.map((ord) => buildKdsTicketHtml(ord)).join("")
              : `<div class="col-span-full py-20 text-center text-slate-500 font-bold">Semua pesanan stasiun ${escapeHtml(stationFilter)} sudah selesai!</div>`
          }
        </div>
      </div>
    `;
  }

  // ==========================================================================
  // 8. HALAMAN SELF-ORDER PELANGGAN VIA QR CODE MEJA (DENGAN FOTO & PANGGIL PELAYAN)
  // ==========================================================================
  async function launchCustomerQrOrderScreen(tenantId, tableNumber) {
    ["login-screen", "license-lock-screen", "main-app"].forEach((id) => {
      document.getElementById(id)?.classList.add("hidden");
    });

    ensureStandaloneModalFallback();

    const st = getCoreAppState();
    let products = st?.products ? st.products.filter((p) => p.active !== false) : [];
    let categories = st?.categories || [];
    let storeName = st?.config?.storeName || "ARTUR POS Resto & Cafe";

    const sb = getSupaClient();
    if (sb) {
      try {
        const cleanTenant = String(tenantId || "").trim().toUpperCase();
        const docId = cleanTenant.startsWith("TENANT_") ? cleanTenant : "TENANT_" + cleanTenant;
        const { data } = await sb.from("artur_cloud_state").select("state_json").eq("id", docId).maybeSingle();
        if (data?.state_json) {
          products = (data.state_json.products || []).filter((p) => p.active !== false);
          categories = data.state_json.categories || categories;
          storeName = data.state_json.config?.storeName || storeName;
        }
      } catch (e) {}
    }

    const renderQrCatalog = () => {
      const catNames = ["SEMUA", ...new Set(categories.map((c) => c.name))];
      const filteredProds = products.filter((p) => {
        const catObj = categories.find((c) => c.id === p.categoryId || c.id === p.classId);
        const catMatch = fnbState.qrActiveCategory === "SEMUA" || (catObj && catObj.name === fnbState.qrActiveCategory);
        const qMatch =
          !fnbState.qrSearchQuery ||
          p.name.toLowerCase().includes(fnbState.qrSearchQuery.toLowerCase()) ||
          (p.description || "").toLowerCase().includes(fnbState.qrSearchQuery.toLowerCase());
        return catMatch && qMatch;
      });

      const totalQty = fnbState.qrCart.reduce((s, i) => s + i.qty, 0);
      const totalAmt = fnbState.qrCart.reduce((s, i) => s + i.price * i.qty, 0);

      let qrRoot = document.getElementById("qr-self-order-root");
      if (!qrRoot) {
        qrRoot = document.createElement("div");
        qrRoot.id = "qr-self-order-root";
        document.body.appendChild(qrRoot);
      }

      qrRoot.innerHTML = `
        <div class="min-h-screen bg-slate-50 text-slate-900 pb-32">
          <!-- Top Header -->
          <header class="sticky top-0 z-30 bg-navy-900 text-white px-4 py-3.5 shadow-lg">
            <div class="max-w-2xl mx-auto flex items-center justify-between gap-2">
              <div>
                <p class="text-[10px] uppercase tracking-wider text-amber-400 font-extrabold">DIGITAL SELF-ORDER MENU</p>
                <h1 class="text-base font-black leading-tight">${escapeHtml(storeName)}</h1>
              </div>
              <div class="flex items-center gap-2">
                <button type="button" onclick="window.qrCustomerActions.callWaiter('${escapeHtml(tenantId)}', '${escapeHtml(
        tableNumber
      )}')" class="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-extrabold shadow">
                  🔔 Panggil / Minta Bill
                </button>
                <span class="px-3 py-1.5 rounded-xl bg-amber-500 text-navy-950 font-black text-xs">
                  ${escapeHtml(tableNumber)}
                </span>
              </div>
            </div>
          </header>

          <main class="max-w-2xl mx-auto p-4 space-y-4">
            <!-- Input Nama & Pencarian -->
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 bg-white p-3.5 rounded-2xl border border-slate-200 shadow-xs">
              <div>
                <label class="block text-[11px] font-bold text-slate-500 mb-1">Nama Pemesan</label>
                <input type="text" id="qr-guest-name" value="Tamu ${escapeHtml(
                  tableNumber
                )}" class="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold" />
              </div>
              <div>
                <label class="block text-[11px] font-bold text-slate-500 mb-1">Cari Menu Favorit</label>
                <input type="text" id="qr-search-input" value="${escapeHtml(
                  fnbState.qrSearchQuery
                )}" placeholder="Ketik nama makanan / minuman..." class="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs" />
              </div>
            </div>

            <!-- Filter Kategori -->
            <div class="flex items-center gap-2 overflow-x-auto pb-1">
              ${catNames
                .map((cName) => {
                  const active = fnbState.qrActiveCategory === cName;
                  return `<button type="button" onclick="window.qrCustomerActions.setCategory('${escapeHtml(
                    cName
                  )}')" class="px-3.5 py-1.5 rounded-full text-xs font-extrabold shrink-0 transition ${
                    active ? "bg-navy-900 text-amber-400 shadow" : "bg-white text-slate-600 border border-slate-200"
                  }">${escapeHtml(cName)}</button>`;
                })
                .join("")}
            </div>

            <!-- Grid Kartu Menu Bergambar -->
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              ${filteredProds
                .map((p) => {
                  const inCartQty = fnbState.qrCart
                    .filter((c) => c.productId === p.id)
                    .reduce((s, c) => s + c.qty, 0);
                  const hasMods = Array.isArray(p.modifiers) && p.modifiers.length > 0;

                  return `
                  <div class="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs flex flex-col justify-between">
                    <div>
                      <div class="relative h-40 bg-slate-100 overflow-hidden">
                        ${
                          p.imageUrl
                            ? `<img src="${p.imageUrl}" alt="${escapeHtml(p.name)}" class="w-full h-full object-cover" />`
                            : `<div class="w-full h-full flex flex-col items-center justify-center text-slate-300">
                                <span class="text-4xl">🍽️</span>
                                <span class="text-[10px] font-bold mt-1">${escapeHtml(p.sku || "MENU")}</span>
                              </div>`
                        }
                        ${
                          p.isBestSeller
                            ? `<span class="absolute top-2.5 left-2.5 px-2.5 py-1 rounded-full bg-amber-500 text-navy-950 text-[10px] font-black shadow">⭐ Favorit</span>`
                            : ""
                        }
                        ${
                          inCartQty > 0
                            ? `<span class="absolute top-2.5 right-2.5 px-2.5 py-1 rounded-full bg-emerald-600 text-white text-[10px] font-black shadow">${inCartQty}x di Keranjang</span>`
                            : ""
                        }
                      </div>

                      <div class="p-3.5 space-y-1">
                        <h3 class="text-sm font-black text-slate-900 leading-snug">${escapeHtml(p.name)}</h3>
                        ${
                          p.description
                            ? `<p class="text-[11px] text-slate-500 line-clamp-2 leading-relaxed">${escapeHtml(p.description)}</p>`
                            : ""
                        }
                      </div>
                    </div>

                    <div class="px-3.5 pb-3.5 pt-2 flex items-center justify-between gap-2">
                      <span class="text-sm font-black text-amber-600">${formatRp(p.price)}</span>
                      <button type="button" onclick="window.qrCustomerActions.selectItem('${escapeHtml(String(p.id))}')" class="px-4 py-2 rounded-xl bg-navy-900 hover:bg-navy-800 text-white text-xs font-extrabold shadow-xs cursor-pointer">
                        ${hasMods ? "+ Pilih Varian" : "+ Tambah"}
                      </button>
                    </div>
                  </div>`;
                })
                .join("")}
            </div>
          </main>

          ${
            totalQty > 0
              ? `
            <div class="fixed bottom-4 inset-x-4 max-w-2xl mx-auto z-40">
              <button type="button" onclick="window.qrCustomerActions.submitOrder('${escapeHtml(tenantId)}', '${escapeHtml(
                  tableNumber
                )}')" class="w-full py-3.5 px-5 rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white shadow-2xl flex items-center justify-between font-black text-sm">
                <span>Kirim Pesanan (${totalQty} Item)</span>
                <span>${formatRp(totalAmt)} →</span>
              </button>
            </div>
          `
              : ""
          }
        </div>
      `;

      const searchInp = document.getElementById("qr-search-input");
      if (searchInp) {
        searchInp.oninput = (e) => {
          fnbState.qrSearchQuery = e.target.value;
          renderQrCatalog();
        };
      }
    };

    window.qrCustomerActions = {
      setCategory(cat) {
        fnbState.qrActiveCategory = cat;
        renderQrCatalog();
      },

      selectItem(prodId) {
        const prod = products.find((p) => String(p.id) === String(prodId));
        if (!prod) return;

        ensureStandaloneModalFallback();

        if (Array.isArray(prod.modifiers) && prod.modifiers.length > 0) {
          openModifierSelectionModal(prod, (configuredItem) => {
            fnbState.qrCart.push(configuredItem);
            renderQrCatalog();
          });
          return;
        }

        const ex = fnbState.qrCart.find((c) => String(c.productId) === String(prodId));
        if (ex) ex.qty += 1;
        else {
          fnbState.qrCart.push({
            productId: prod.id,
            sku: prod.sku,
            name: prod.name,
            price: Number(prod.price),
            cost: Number(prod.cost || 0),
            qty: 1,
            note: "Order QR"
          });
        }
        renderQrCatalog();
      },

      async callWaiter(tId, tblNum) {
        const sbClient = getSupaClient();
        const cleanTenant = String(tId || "").trim().toUpperCase().replace(/^TENANT_/, "");
        const cleanTbl = String(tblNum || "").trim();
        if (sbClient) {
          try {
            const { data: tblList } = await sbClient
              .from("artur_tables")
              .select("*")
              .in("tenant_id", [cleanTenant, "TENANT_" + cleanTenant]);

            const tbl = (tblList || []).find(
              (t) => String(t.table_number || "").trim().toUpperCase() === cleanTbl.toUpperCase()
            );

            if (tbl) {
              await sbClient
                .from("artur_tables")
                .update({ status: "MENUNGGU_BILL", updated_at: new Date().toISOString() })
                .eq("id", tbl.id);
            }
          } catch (e) {}
        }
        if (typeof showToast === "function") {
          showToast(`Notifikasi dikirim ke kasir! Pelayan akan segera menuju ${tblNum}.`, "success");
        }
      },

      async submitOrder(tId, tblNum) {
        if (!fnbState.qrCart.length) return;
        const guestName = document.getElementById("qr-guest-name")?.value.trim() || `Tamu ${tblNum}`;
        const now = new Date().toISOString();
        const cleanTenant = String(tId || "").trim().toUpperCase().replace(/^TENANT_/, "");
        const cleanTbl = String(tblNum || "").trim();
        const billId = "BILL-QR-" + Date.now();
        const sub = fnbState.qrCart.reduce((s, i) => s + i.price * i.qty, 0);

        let targetTableId = "TBL-QR-" + cleanTbl;
        const sbClient = getSupaClient();

        if (sbClient) {
          try {
            const { data: tblList } = await sbClient
              .from("artur_tables")
              .select("*")
              .in("tenant_id", [cleanTenant, "TENANT_" + cleanTenant]);

            const existingTbl = (tblList || []).find(
              (t) => String(t.table_number || "").trim().toUpperCase() === cleanTbl.toUpperCase()
            );

            if (existingTbl) {
              targetTableId = existingTbl.id;
              await sbClient
                .from("artur_tables")
                .update({ status: "TERISI", active_bill_id: billId, updated_at: now })
                .eq("id", existingTbl.id);
            } else {
              await sbClient.from("artur_tables").upsert(
                {
                  id: targetTableId,
                  tenant_id: cleanTenant,
                  table_number: cleanTbl,
                  area_name: "QR Self-Order",
                  capacity: 4,
                  status: "TERISI",
                  active_bill_id: billId,
                  merged_into_table_id: null,
                  updated_at: now
                },
                { onConflict: "id" }
              );
            }
          } catch (e) {}
        }

        const billPayload = {
          id: billId,
          tenant_id: cleanTenant,
          table_id: targetTableId,
          table_number: cleanTbl,
          customer_name: guestName,
          pax: 2,
          status: "OPEN",
          source: "QR_SELF_ORDER",
          has_unread_qr_order: true,
          items_json: fnbState.qrCart,
          subtotal: sub,
          tax_amount: 0,
          service_amount: 0,
          grand_total: sub,
          merged_tables: [],
          opened_at: now,
          updated_at: now
        };

        const kdsPayloads = createMultiStationKdsTickets({
          tenantId: cleanTenant,
          billId: billId,
          tableNumber: cleanTbl,
          orderType: "QR_ORDER",
          items: fnbState.qrCart,
          notes: "Self-Order QR: " + guestName,
          now
        });

        if (sbClient) {
          try {
            await Promise.all([
              sbClient.from("artur_open_bills").upsert(billPayload, { onConflict: "id" }),
              kdsPayloads.length
                ? sbClient.from("artur_kds_orders").upsert(kdsPayloads, { onConflict: "id" })
                : Promise.resolve()
            ]);
          } catch (e) {}
        }

        // Simpan juga ke cache lokal jika dibuka di browser yang sama
        loadFnbLocalCache();
        fnbState.openBills.unshift(billPayload);
        kdsPayloads.forEach((k) => fnbState.kdsOrders.unshift(k));
        const localTbl = fnbState.tables.find(
          (t) => String(t.table_number || "").trim().toUpperCase() === cleanTbl.toUpperCase()
        );
        if (localTbl) {
          localTbl.status = "TERISI";
          localTbl.active_bill_id = billId;
        }
        saveFnbLocalCache();

        fnbState.qrCart = [];
        const qrRoot = document.getElementById("qr-self-order-root");
        if (qrRoot) {
          qrRoot.innerHTML = `
            <div class="min-h-screen bg-emerald-600 text-white flex flex-col items-center justify-center p-6 text-center space-y-4">
              <div class="w-16 h-16 rounded-full bg-white text-emerald-600 flex items-center justify-center text-3xl font-black shadow-lg">✓</div>
              <h1 class="text-2xl font-black">Pesanan Terkirim ke Dapur!</h1>
              <p class="text-sm opacity-95 max-w-sm">Terima kasih <b>${escapeHtml(guestName)}</b>. Mohon tunggu sejenak di <b>${escapeHtml(
            tblNum
          )}</b>, pesanan Anda sedang disiapkan.</p>
              <button type="button" onclick="location.reload()" class="px-5 py-2.5 rounded-xl bg-navy-900 text-white text-xs font-extrabold shadow">
                Pesan Menu Tambahan
              </button>
            </div>
          `;
        }
      }
    };

    renderQrCatalog();
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  // ==========================================================================
  // 9. HALAMAN MANAJEMEN CRM LOYALTY MEMBER & POIN
  // ==========================================================================
  function renderCrmMembersView(container) {
    if (!container) container = document.getElementById("module-container");
    if (!container) return;

    const st = getCoreAppState();
    const members = st?.members || [];
    const cfg = st?.loyaltyConfig || { earnRateRp: 10000, pointValueRp: 500 };

    container.innerHTML = `
      <div class="space-y-4 text-xs">
        <div class="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h3 class="text-base font-extrabold flex items-center gap-2">
              <i data-lucide="award" class="w-5 h-5 text-emerald-500"></i>
              <span>CRM Loyalty Member &amp; Pengaturan Poin Belanja</span>
            </h3>
            <p class="text-slate-400 mt-0.5">Kelola database member, poin belanja otomatis, serta pengaturan nilai tukar poin.</p>
          </div>
          <button type="button" id="btn-crm-new-member" class="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold flex items-center gap-1.5 shadow">
            <i data-lucide="user-plus" class="w-4 h-4"></i>
            <span>Daftarkan Member Baru</span>
          </button>
        </div>

        <!-- Konfigurasi Rasio Poin -->
        <div class="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800 grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
          <div>
            <label class="block font-bold mb-1">Belanja Minimum Dapat 1 Poin (Rp)</label>
            <input type="number" id="crm-cfg-earn-rate" value="${cfg.earnRateRp}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono font-bold" />
          </div>
          <div>
            <label class="block font-bold mb-1">Nilai Diskon per 1 Poin (Rp)</label>
            <input type="number" id="crm-cfg-point-value" value="${cfg.pointValueRp}" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono font-bold" />
          </div>
          <button type="button" id="btn-save-crm-config" class="py-2.5 px-4 rounded-xl bg-navy-900 text-cyanbrand-400 font-extrabold">
            Simpan Aturan Poin
          </button>
        </div>

        <!-- Tabel Member -->
        <div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-x-auto">
          <table class="w-full text-left border-collapse">
            <thead>
              <tr class="border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase text-slate-400 bg-slate-50 dark:bg-slate-800/50">
                <th class="p-3.5">Nama Member</th>
                <th class="p-3.5">No. WhatsApp</th>
                <th class="p-3.5">Tier</th>
                <th class="p-3.5 text-right">Total Belanja</th>
                <th class="p-3.5 text-right">Saldo Poin</th>
                <th class="p-3.5 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
              ${
                members.length === 0
                  ? `<tr><td colspan="6" class="p-8 text-center text-slate-400">Belum ada member terdaftar.</td></tr>`
                  : members
                      .map(
                        (m) => `
                  <tr class="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td class="p-3.5 font-extrabold">${escapeHtml(m.name)}</td>
                    <td class="p-3.5 font-mono">${escapeHtml(m.phone)}</td>
                    <td class="p-3.5">
                      <span class="px-2.5 py-0.5 rounded-full text-[10px] font-black ${
                        m.tier === "PLATINUM"
                          ? "bg-purple-500/20 text-purple-500"
                          : m.tier === "GOLD"
                          ? "bg-amber-500/20 text-amber-500"
                          : "bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300"
                      }">${escapeHtml(m.tier || "SILVER")}</span>
                    </td>
                    <td class="p-3.5 text-right font-mono font-bold">${formatRp(m.totalSpent || 0)}</td>
                    <td class="p-3.5 text-right font-mono font-black text-emerald-500">${Number(m.points || 0)} Pts</td>
                    <td class="p-3.5 text-right space-x-2">
                      <a href="https://wa.me/${normalizeWaPhone(m.phone)}" target="_blank" class="px-2.5 py-1 rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 font-bold">Chat WA</a>
                      <button type="button" onclick="window.deleteCrmMember('${m.id}')" class="text-rose-500 font-bold hover:underline">Hapus</button>
                    </td>
                  </tr>`
                      )
                      .join("")
              }
            </tbody>
          </table>
        </div>
      </div>
    `;

    document.getElementById("btn-crm-new-member")?.addEventListener("click", () => {
      openAddCrmMemberModal(() => renderCrmMembersView(container));
    });

    document.getElementById("btn-save-crm-config")?.addEventListener("click", () => {
      const earnRateRp = Math.max(1000, Number(document.getElementById("crm-cfg-earn-rate")?.value || 10000));
      const pointValueRp = Math.max(1, Number(document.getElementById("crm-cfg-point-value")?.value || 500));
      st.loyaltyConfig = { earnRateRp, pointValueRp };
      persistCoreStateToCloud();
      if (typeof showToast === "function") showToast("Aturan poin loyalty berhasil disimpan!", "success");
    });
  }

  function openAddCrmMemberModal(onSuccess) {
    openModal(
      `
      <div class="p-6 space-y-4 text-xs">
        <div class="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
          <h3 class="text-base font-extrabold">Registrasi Member Loyalty Baru</h3>
          <button type="button" onclick="closeModal()" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">✕</button>
        </div>
        <div class="space-y-3">
          <div>
            <label class="block font-bold mb-1">Nama Lengkap Pelanggan *</label>
            <input type="text" id="new-mbr-name" placeholder="Contoh: Budi Santoso" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-bold" />
          </div>
          <div>
            <label class="block font-bold mb-1">Nomor WhatsApp (ID Member) *</label>
            <input type="tel" id="new-mbr-phone" placeholder="Contoh: 081234567890" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono font-bold" />
          </div>
          <div>
            <label class="block font-bold mb-1">Bonus Poin Awal (Opsional)</label>
            <input type="number" id="new-mbr-points" value="10" min="0" class="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono font-bold" />
          </div>
        </div>
        <div class="flex justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
          <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 font-bold">Batal</button>
          <button type="button" id="btn-submit-new-mbr" class="px-5 py-2 rounded-xl bg-emerald-600 text-white font-extrabold">Simpan Member</button>
        </div>
      </div>
    `,
      "max-w-md"
    );

    document.getElementById("btn-submit-new-mbr")?.addEventListener("click", () => {
      const name = document.getElementById("new-mbr-name")?.value.trim();
      const phone = document.getElementById("new-mbr-phone")?.value.trim();
      const points = parseInt(document.getElementById("new-mbr-points")?.value || "0", 10);
      if (!name || !phone) {
        if (typeof showToast === "function") showToast("Nama dan Nomor WhatsApp wajib diisi!", "warning");
        return;
      }

      const st = getCoreAppState();
      if (!Array.isArray(st.members)) st.members = [];
      const newMbr = {
        id: "MBR-" + Date.now(),
        name,
        phone,
        points: Math.max(0, points),
        totalSpent: 0,
        tier: "SILVER",
        joinedAt: new Date().toISOString()
      };
      st.members.unshift(newMbr);
      fnbState.selectedMemberId = newMbr.id;
      persistCoreStateToCloud();
      closeModal();
      if (typeof showToast === "function") showToast(`Member "${name}" berhasil didaftarkan!`, "success");
      if (typeof onSuccess === "function") onSuccess(newMbr);
    });
  }

  window.deleteCrmMember = function (memberId) {
    const st = getCoreAppState();
    if (!st || !Array.isArray(st.members)) return;
    st.members = st.members.filter((m) => m.id !== memberId);
    persistCoreStateToCloud();
    renderCrmMembersView();
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initArturFnbModule);
  } else {
    initArturFnbModule();
  }
})();