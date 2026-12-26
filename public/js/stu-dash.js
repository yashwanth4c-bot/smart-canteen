let cart = {};
let stockMap = {};
let menuMeta = {};
let orderHistory = [];
let activeCategory = "all";
let onlyFitsBreak = false;
let currentTab = "menu";
let activePreparingOrders = 0;
let toastTimer;
let isPlacingOrder = false;

let canteenStatus = {
    is_open: true,
    current_token: 0,
    last_token_issued: 100
};
let lastOrderStatuses = new Map();
let hasLoadedOrdersOnce = false;

// ================= SMART TIME GUARD CONFIG =================
const TIME_GUARD_CONFIG = {
    eatWalkBufferMin: 3,
    queueFactorPerOrder: 0.5,
    baseQueueLoad: 0,
    counterBufferSingleCounter: 0,
    counterBufferStandard: 1,
    breakSchedule: [
        { label: "Short Break", start: "10:45", end: "11:00" },
        { label: "Lunch Break", start: "12:30", end: "13:15" },
        { label: "Evening Break", start: "15:15", end: "15:30" }
    ]
};

// Break selection state: "auto" | "none" | 10 | 15 | 45
let breakMode = "none";

// ================= AUTH & API HELPERS =================
function getAuthToken() {
    return localStorage.getItem("authToken") || "";
}

function clearAuthAndRedirect() {
    localStorage.removeItem("authToken");
    localStorage.removeItem("currentUser");
    localStorage.removeItem("userRole");
    localStorage.removeItem("studentRegNo");
    localStorage.removeItem("studentEmail");
    localStorage.removeItem("adminId");
    window.location.href = "index.html";
}

function logout() {
    clearAuthAndRedirect();
}

async function apiFetch(url, options = {}) {
    const token = getAuthToken();
    const headers = { ...(options.headers || {}) };

    if (token) {
        headers.Authorization = `Bearer ${token}`;
    }
    if (options.body && !headers["Content-Type"]) {
        headers["Content-Type"] = "application/json";
    }

    const res = await fetch(url, { ...options, headers });
    let data = null;
    try {
        data = await res.json();
    } catch {
        data = null;
    }

    if (res.status === 401 && options.requireAuth !== false) {
        clearAuthAndRedirect();
        const err = new Error("Session expired.");
        err.handled = true;
        throw err;
    }

    return { ok: res.ok, status: res.status, data };
}

// ================= HELPERS =================
function escapeHtml(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function formatMoney(value) {
    const num = Number(value) || 0;
    return Number.isInteger(num) ? String(num) : num.toFixed(2);
}

function normalizePrepType(rawType) {
    const val = String(rawType || "").toLowerCase();
    if (val === "cooked" || val.includes("made") || val.includes("fresh")) {
        return "cooked";
    }
    return "counter";
}

function formatStatusLabel(statusKey) {
    const s = String(statusKey || "preparing").toLowerCase();
    return s.charAt(0).toUpperCase() + s.slice(1);
}

function getActionSlotId(itemName) {
    return `action-${itemName.replace(/\s+/g, "-")}`;
}

function getFoodCard(itemName) {
    return Array.from(document.querySelectorAll(".food-card")).find(
        (card) => card.dataset.item === itemName
    );
}

function showToast(message) {
    const toast = document.getElementById("toast");
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
        toast.classList.remove("show");
    }, 2800);
}

// ================= USER PROFILE & MENU INIT =================
function initUserProfile(user = null) {
    let profile = user;
    if (!profile) {
        try {
            profile = JSON.parse(localStorage.getItem("currentUser") || "null");
        } catch {
            profile = null;
        }
    }

    const regNo = (profile && profile.user_code) || localStorage.getItem("studentRegNo") || "—";
    const rawEmail = (profile && profile.email) || localStorage.getItem("studentEmail") || regNo;

    let displayName = profile && profile.full_name ? profile.full_name.trim() : "";
    if (!displayName) {
        const localPart = rawEmail.includes("@") ? rawEmail.split("@")[0] : rawEmail;
        const cleaned = localPart.replace(/[._-]+/g, " ").trim() || "Student";
        displayName = cleaned
            .split(" ")
            .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
            .join(" ");
    }

    const parts = displayName.split(/\s+/).filter(Boolean);
    const initials = parts.length > 1
        ? (parts[0][0] + parts[1][0]).toUpperCase()
        : displayName.slice(0, 2).toUpperCase();

    const heroNameEl = document.getElementById("heroDisplayName");
    const navNameEl = document.getElementById("navDisplayName");
    const dropdownNameEl = document.getElementById("dropdownName");
    const dropdownEmailEl = document.getElementById("dropdownEmail");
    const navAvatarEl = document.getElementById("navAvatar");

    if (heroNameEl) heroNameEl.textContent = displayName;
    if (navNameEl) navNameEl.textContent = displayName;
    if (dropdownNameEl) dropdownNameEl.textContent = displayName;
    if (dropdownEmailEl) dropdownEmailEl.textContent = rawEmail;
    if (navAvatarEl) navAvatarEl.textContent = initials;

    const metaValues = document.querySelectorAll(".dropdown-meta strong");
    if (metaValues[1]) {
        metaValues[1].textContent = regNo;
    }
}

function initMenuData() {
    const cards = document.querySelectorAll(".food-card");
    const categories = new Set();

    cards.forEach((card) => {
        const name = card.dataset.item;
        const category = (card.dataset.category || "").toLowerCase();
        const price = Number(card.dataset.price) || 0;
        const stock = Number(card.dataset.stock) || 0;
        const prepMinutes = Number(card.dataset.prep) || 5;
        const prepType = normalizePrepType(card.dataset.prepType || "counter");

        stockMap[name] = stock;
        menuMeta[name] = {
            id: card.dataset.menuId ? Number(card.dataset.menuId) : null,
            name,
            category,
            price,
            prepMinutes,
            prepType,
            isAvailable: true
        };
        categories.add(category);
    });

    updateHeroCounts(categories.size);
}

function updateCardDisplayedPrice(card, price) {
    const priceCandidates = card.querySelectorAll(".food-price, .price");
    priceCandidates.forEach((el) => {
        if (el.children.length === 0 && el.textContent.includes("₹")) {
            el.textContent = `₹${formatMoney(price)}`;
        }
    });
}

function updateHeroCounts(categoryCount = null) {
    const availableCount = Object.keys(stockMap).filter(
        (name) => stockMap[name] > 0 && (!menuMeta[name] || menuMeta[name].isAvailable !== false)
    ).length;
    const availableEl = document.getElementById("heroAvailableCount");
    const categoryEl = document.getElementById("heroCategoryCount");

    if (availableEl) availableEl.textContent = availableCount;
    if (categoryEl && categoryCount !== null) categoryEl.textContent = categoryCount;
}

// ================= API SYNC =================
async function loadCanteenStatus() {
    try {
        const { ok, data } = await apiFetch("/api/canteen/status", { requireAuth: false });
        if (!ok || !data) return;

        canteenStatus = {
            is_open: Boolean(data.is_open),
            current_token: Number(data.current_token) || 0,
            last_token_issued: Number(data.last_token_issued) || 0
        };
        updateCheckoutButtonState();
        refreshTimeGuardUI(new Date());
    } catch {
        // Keep last known status if offline momentarily
    }
}

async function syncMenuFromAPI() {
    try {
        const { ok, data } = await apiFetch("/api/menu", { requireAuth: false });
        if (!ok || !Array.isArray(data)) return;

        const cards = Array.from(document.querySelectorAll(".food-card"));
        const cardByLowerName = new Map();
        cards.forEach((card) => {
            if (card.dataset.item) {
                cardByLowerName.set(card.dataset.item.trim().toLowerCase(), card);
            }
        });

        const seenKeys = new Set();
        const categories = new Set();
        const cartNotices = [];

        data.forEach((dbItem) => {
            const keyLower = String(dbItem.name || "").trim().toLowerCase();
            const card = cardByLowerName.get(keyLower);
            if (!card) return;

            const cardKey = card.dataset.item;
            const normCategory = String(dbItem.category || "").trim().toLowerCase();
            const price = Number(dbItem.price) || 0;
            const isAvailable = Boolean(dbItem.is_available);
            const effectiveStock = isAvailable ? Math.max(0, Number(dbItem.stock) || 0) : 0;
            const prepMinutes = Math.max(1, Number(dbItem.prep_minutes) || 5);
            const prepType = normalizePrepType(dbItem.prep_type);

            seenKeys.add(cardKey);
            categories.add(normCategory);

            stockMap[cardKey] = effectiveStock;
            menuMeta[cardKey] = {
                id: Number(dbItem.id),
                name: cardKey,
                dbName: dbItem.name,
                category: normCategory,
                price,
                prepMinutes,
                prepType,
                isAvailable
            };

            card.dataset.dbMissing = "0";
            card.dataset.menuId = String(dbItem.id);
            card.dataset.category = normCategory;
            card.dataset.price = String(price);
            card.dataset.stock = String(effectiveStock);
            card.dataset.prep = String(prepMinutes);
            card.dataset.prepType = prepType;

            updateCardDisplayedPrice(card, price);
            updateCardStockBadge(cardKey);

            // Keep cart synced with latest DB price & stock
            if (cart[cardKey]) {
                if (effectiveStock <= 0) {
                    delete cart[cardKey];
                    cartNotices.push(`${cardKey} is now sold out and was removed from your cart.`);
                } else {
                    if (cart[cardKey].quantity > effectiveStock) {
                        cart[cardKey].quantity = effectiveStock;
                        cartNotices.push(`${cardKey} quantity adjusted to ${effectiveStock} (stock updated).`);
                    }
                    cart[cardKey].price = price;
                }
            }
        });

        // Hide any hardcoded cards removed from DB
        cards.forEach((card) => {
            const cardKey = card.dataset.item;
            if (cardKey && !seenKeys.has(cardKey)) {
                card.dataset.dbMissing = "1";
                stockMap[cardKey] = 0;
                if (menuMeta[cardKey]) menuMeta[cardKey].isAvailable = false;
                if (cart[cardKey]) {
                    delete cart[cardKey];
                    cartNotices.push(`${cardKey} is no longer on the menu.`);
                }
            }
        });

        Object.keys(menuMeta).forEach((name) => {
            renderCardAction(name, menuMeta[name].price);
        });

        updateHeroCounts(categories.size);
        renderCart();
        refreshTimeGuardUI(new Date());
        applyFilters();

        if (cartNotices.length > 0) {
            showToast(cartNotices[0]);
        }
    } catch (err) {
        if (!err.handled) {
            console.error("Failed to sync menu:", err);
        }
    }
}

async function loadMyOrders(suppressAlerts = false) {
    try {
        const { ok, data } = await apiFetch("/api/orders/my");
        if (!ok || !Array.isArray(data)) return;

        const nextStatuses = new Map();
        const readyAlerts = [];

        orderHistory = data.map((order) => {
            const statusKey = String(order.status || "preparing").toLowerCase();
            nextStatuses.set(order.id, statusKey);

            if (hasLoadedOrdersOnce && !suppressAlerts) {
                const prev = lastOrderStatuses.get(order.id);
                if (prev === "preparing" && statusKey === "ready") {
                    readyAlerts.push(order.token_number);
                }
            }

            const placedDate = new Date(order.placed_at);
            const validPlaced = !Number.isNaN(placedDate.getTime()) ? placedDate : new Date();
            const estPrep = Math.max(1, Number(order.est_prep_minutes) || 5);
            const readyDate = addMinutes(validPlaced, estPrep);
            const itemsSummary = Array.isArray(order.items)
                ? order.items.map((it) => `${it.item_name} × ${it.quantity}`).join(", ")
                : "";

            return {
                id: order.id,
                token: order.token_number,
                items: itemsSummary,
                total: Number(order.total_amount) || 0,
                placedAt: formatTime(validPlaced),
                readyAt: formatTime(readyDate),
                statusKey,
                status: formatStatusLabel(statusKey)
            };
        });

        lastOrderStatuses = nextStatuses;
        hasLoadedOrdersOnce = true;

        activePreparingOrders = orderHistory.filter((o) => o.statusKey === "preparing").length;

        renderOrders();
        refreshTimeGuardUI(new Date());

        if (readyAlerts.length > 0) {
            showToast(`Token #${readyAlerts[0]} is READY for pickup!`);
        }
    } catch (err) {
        if (!err.handled) {
            console.error("Failed to load orders:", err);
        }
    }
}

async function verifySessionAndLoad() {
    if (!getAuthToken()) {
        clearAuthAndRedirect();
        return;
    }

    try {
        const { ok, data } = await apiFetch("/api/auth/me");
        if (ok && data && data.user) {
            localStorage.setItem("currentUser", JSON.stringify(data.user));
            localStorage.setItem("userRole", data.user.role);
            if (data.user.role === "student") {
                localStorage.setItem("studentRegNo", data.user.user_code);
                if (data.user.email) localStorage.setItem("studentEmail", data.user.email);
            }
            initUserProfile(data.user);
        } else {
            clearAuthAndRedirect();
            return;
        }
    } catch (err) {
        if (!err.handled) {
            showToast("Cannot reach the server. Check if node server.js is running.");
        }
        return;
    }

    await Promise.all([
        loadCanteenStatus(),
        syncMenuFromAPI(),
        loadMyOrders(true)
    ]);
}

// ================= TIME & BREAK WINDOW HELPERS =================
function parseTimeToMinutes(hhmm) {
    const [h, m] = hhmm.split(":").map(Number);
    return h * 60 + m;
}

function formatTime(dateObj) {
    return dateObj.toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        hour12: true
    });
}

function addMinutes(dateObj, mins) {
    return new Date(dateObj.getTime() + mins * 60000);
}

function detectScheduledBreak(now = new Date()) {
    const nowMin = now.getHours() * 60 + now.getMinutes();

    for (const slot of TIME_GUARD_CONFIG.breakSchedule) {
        const startMin = parseTimeToMinutes(slot.start);
        const endMin = parseTimeToMinutes(slot.end);
        if (nowMin >= startMin && nowMin < endMin) {
            return {
                label: slot.label,
                remainingMinutes: Math.max(1, endMin - nowMin),
                endDate: addMinutes(now, Math.max(1, endMin - nowMin))
            };
        }
    }
    return null;
}

function getActiveBreakWindow(now = new Date()) {
    const scheduled = detectScheduledBreak(now);

    if (breakMode === "auto") {
        if (scheduled) {
            return {
                minutes: scheduled.remainingMinutes,
                label: scheduled.label,
                isAuto: true
            };
        }
        return { minutes: null, label: "No Rush", isAuto: false };
    }

    if (typeof breakMode === "number" && breakMode > 0) {
        return {
            minutes: breakMode,
            label: `${breakMode} min break`,
            isAuto: false
        };
    }

    return { minutes: null, label: "No Rush", isAuto: false };
}

// ================= QUEUE-AWARE PREP CALCULATION =================
function getActiveQueueCount() {
    return TIME_GUARD_CONFIG.baseQueueLoad + activePreparingOrders;
}

function calculateEstimatedPrep(itemsList) {
    if (!itemsList || itemsList.length === 0) return 0;

    const maxPrep = Math.max(...itemsList.map((entry) => entry.prepMinutes));
    const hasCooked = itemsList.some((entry) => entry.prepType === "cooked");
    const totalQty = itemsList.reduce((sum, entry) => sum + (entry.quantity || 1), 0);

    const counterBuffer = (hasCooked || totalQty > 1)
        ? TIME_GUARD_CONFIG.counterBufferStandard
        : TIME_GUARD_CONFIG.counterBufferSingleCounter;

    const queueDelay = getActiveQueueCount() * TIME_GUARD_CONFIG.queueFactorPerOrder;
    return Math.max(1, Math.round(maxPrep + counterBuffer + queueDelay));
}

function estimateSingleItemPrep(itemName) {
    const meta = menuMeta[itemName];
    if (!meta) return 5;
    return calculateEstimatedPrep([{
        prepMinutes: meta.prepMinutes,
        prepType: meta.prepType,
        quantity: 1
    }]);
}

function estimateCartPrep() {
    const entries = Object.keys(cart).map((name) => {
        const meta = menuMeta[name] || { prepMinutes: 5, prepType: "cooked" };
        return {
            name,
            prepMinutes: meta.prepMinutes,
            prepType: meta.prepType,
            quantity: cart[name].quantity
        };
    });
    return calculateEstimatedPrep(entries);
}

function itemFitsBreak(itemName, breakMinutes) {
    if (!breakMinutes) return true;
    if ((stockMap[itemName] ?? 0) <= 0) return false;
    const estPrep = estimateSingleItemPrep(itemName);
    return (estPrep + TIME_GUARD_CONFIG.eatWalkBufferMin) <= breakMinutes;
}

// ================= LIVE CLOCK & TIME GUARD SYNC =================
function updateClockAndPeriod() {
    const now = new Date();
    const hours = now.getHours();

    let period = "Snacks";
    if (hours >= 7 && hours < 11) {
        period = "Breakfast";
    } else if (hours >= 11 && hours < 16) {
        period = "Lunch";
    } else if (hours >= 16 && hours < 19) {
        period = "Snacks";
    } else {
        period = "Dinner";
    }

    const periodEl = document.getElementById("mealPeriod");
    const clockEl = document.getElementById("liveClock");
    if (periodEl) periodEl.textContent = period;
    if (clockEl) clockEl.textContent = formatTime(now);

    syncBreakPillStates();
    refreshTimeGuardUI(now);
}

function initTimeGuard() {
    const scheduled = detectScheduledBreak(new Date());
    breakMode = scheduled ? "auto" : "none";
    syncBreakPillStates();
    refreshTimeGuardUI(new Date());
}

function resetFitsBreakToggle() {
    onlyFitsBreak = false;
    const toggleBtn = document.getElementById("fitsBreakToggle");
    if (toggleBtn) {
        toggleBtn.classList.remove("active");
        toggleBtn.setAttribute("aria-pressed", "false");
    }
}

function setBreakMode(mode) {
    breakMode = mode;
    syncBreakPillStates();

    if (breakMode === "none" && onlyFitsBreak) {
        resetFitsBreakToggle();
    }

    refreshTimeGuardUI(new Date());
    applyFilters();
}

function syncBreakPillStates() {
    const scheduled = detectScheduledBreak(new Date());
    const autoBtn = document.getElementById("autoBreakBtn");

    if (autoBtn) {
        if (scheduled) {
            autoBtn.classList.remove("hidden");
            autoBtn.textContent = `Auto (${scheduled.remainingMinutes}m)`;
        } else {
            autoBtn.classList.add("hidden");
            if (breakMode === "auto") {
                breakMode = "none";
                if (onlyFitsBreak) {
                    resetFitsBreakToggle();
                }
            }
        }
    }

    document.querySelectorAll(".break-pill").forEach((btn) => {
        btn.classList.toggle("active", String(btn.dataset.break) === String(breakMode));
    });
}

function refreshTimeGuardUI(now = new Date()) {
    const activeBreak = getActiveBreakWindow(now);
    const queueCount = getActiveQueueCount();

    const statusEl = document.getElementById("breakStatusText");
    if (statusEl) {
        if (!canteenStatus.is_open) {
            statusEl.textContent = "Canteen is currently closed · Ordering is paused";
        } else if (activeBreak.minutes) {
            const classTime = formatTime(addMinutes(now, activeBreak.minutes));
            const prefix = activeBreak.isAuto ? `${activeBreak.label} detected` : activeBreak.label;
            statusEl.textContent = `${prefix} · ${activeBreak.minutes}m left (Class ~${classTime})`;
        } else {
            statusEl.textContent = "No Rush · Showing live queue-adjusted pickup times";
        }
    }

    const queueEl = document.getElementById("queueLoadBadge");
    if (queueEl) {
        const servingText = canteenStatus.current_token > 0
            ? ` · Serving #${canteenStatus.current_token}`
            : "";
        queueEl.textContent = !canteenStatus.is_open
            ? `Canteen Closed${servingText}`
            : (queueCount === 1
                ? `Active: 1 order${servingText}`
                : `Active: ${queueCount} orders${servingText}`);
    }

    document.querySelectorAll(".food-card").forEach((card) => {
        const itemName = card.dataset.item;
        const stock = stockMap[itemName] ?? 0;
        const etaEl = card.querySelector(".pickup-eta");
        const fitBadge = card.querySelector(".fit-badge");

        if (stock <= 0) {
            if (etaEl) etaEl.textContent = "Unavailable";
            if (fitBadge) fitBadge.classList.add("hidden");
            return;
        }

        const estPrep = estimateSingleItemPrep(itemName);
        const readyTime = formatTime(addMinutes(now, estPrep));

        if (etaEl) {
            etaEl.textContent = `Ready ~${readyTime}`;
        }

        if (fitBadge) {
            if (activeBreak.minutes && itemFitsBreak(itemName, activeBreak.minutes)) {
                fitBadge.textContent = `⚡ Ready in ${estPrep}m`;
                fitBadge.classList.remove("hidden");
            } else {
                fitBadge.classList.add("hidden");
            }
        }
    });

    renderCheckoutTimeline(now);
    updateFloatingCartMeta(now);
}

// ================= CHECKOUT TIMELINE & SWAP SUGGESTION =================
function findFastSwapCandidate(slowItemName, breakMinutes) {
    const slowMeta = menuMeta[slowItemName];
    if (!slowMeta) return null;

    const slowPrep = estimateSingleItemPrep(slowItemName);
    const candidates = Object.values(menuMeta).filter((item) => {
        if (item.name === slowItemName) return false;
        if ((stockMap[item.name] ?? 0) <= 0) return false;
        if (!item.id) return false;
        const candPrep = estimateSingleItemPrep(item.name);
        return candPrep < slowPrep && (candPrep + TIME_GUARD_CONFIG.eatWalkBufferMin) <= breakMinutes;
    });

    if (candidates.length === 0) return null;

    candidates.sort((a, b) => {
        const sameCatA = a.category === slowMeta.category ? 0 : 1;
        const sameCatB = b.category === slowMeta.category ? 0 : 1;
        if (sameCatA !== sameCatB) return sameCatA - sameCatB;

        const foodA = a.category !== "drinks" ? 0 : 1;
        const foodB = b.category !== "drinks" ? 0 : 1;
        if (foodA !== foodB) return foodA - foodB;

        return estimateSingleItemPrep(a.name) - estimateSingleItemPrep(b.name);
    });

    return candidates[0];
}

function swapCartItem(slowName, fastName) {
    if (!cart[slowName] || !menuMeta[fastName]) return;

    const desiredQty = cart[slowName].quantity;
    const fastMeta = menuMeta[fastName];
    const availableFastStock = stockMap[fastName] ?? 0;

    if (availableFastStock <= 0) {
        showToast(`${fastName} is out of stock.`);
        return;
    }

    const slowPrice = cart[slowName].price;
    delete cart[slowName];
    renderCardAction(slowName, slowPrice);

    const existingFastQty = cart[fastName] ? cart[fastName].quantity : 0;
    const newFastQty = Math.min(availableFastStock, existingFastQty + desiredQty);
    cart[fastName] = { price: fastMeta.price, quantity: newFastQty };

    renderCardAction(fastName, fastMeta.price);
    renderCart();
    showToast(`Switched ${slowName} to ${fastName} to fit your break.`);
}

function renderCheckoutTimeline(now = new Date()) {
    const container = document.getElementById("checkoutTimeline");
    if (!container) return;

    const itemNames = Object.keys(cart);
    if (itemNames.length === 0) {
        container.innerHTML = "";
        return;
    }

    const estPrep = estimateCartPrep();
    const pickupDate = addMinutes(now, estPrep);
    const activeBreak = getActiveBreakWindow(now);
    const queueCount = getActiveQueueCount();

    if (!activeBreak.minutes) {
        container.innerHTML = `
            <div class="timeline-header">
                <span class="timeline-title">Estimated Counter Pickup</span>
                <span class="timeline-meta">~${estPrep} min prep · Active: ${queueCount}</span>
            </div>
            <div class="timeline-track">
                <div class="timeline-fill" style="width: 35%;"></div>
            </div>
            <div class="timeline-milestones">
                <div class="timeline-node">
                    <span>Order Now</span>
                    <strong>${formatTime(now)}</strong>
                </div>
                <div class="timeline-node pickup right">
                    <span>Ready at Counter</span>
                    <strong>~${formatTime(pickupDate)}</strong>
                </div>
            </div>
        `;
        return;
    }

    const breakMinutes = activeBreak.minutes;
    const totalNeeded = estPrep + TIME_GUARD_CONFIG.eatWalkBufferMin;
    const fits = totalNeeded <= breakMinutes;
    const classDate = addMinutes(now, breakMinutes);
    const fillPercent = Math.min(100, Math.max(12, Math.round((totalNeeded / breakMinutes) * 100)));

    let swapHtml = "";
    if (!fits) {
        const slowestItem = [...itemNames].sort(
            (a, b) => estimateSingleItemPrep(b) - estimateSingleItemPrep(a)
        )[0];
        const candidate = findFastSwapCandidate(slowestItem, breakMinutes);

        if (candidate) {
            const candPrep = estimateSingleItemPrep(candidate.name);
            swapHtml = `
                <div class="swap-suggestion">
                    <span>
                        <strong>Tight on time:</strong> ${escapeHtml(slowestItem)} pushes pickup past your break.
                        Try <strong>${escapeHtml(candidate.name)}</strong> (~${candPrep}m) instead.
                    </span>
                    <button type="button" class="swap-btn" data-slow="${escapeHtml(slowestItem)}" data-fast="${escapeHtml(candidate.name)}">
                        Swap
                    </button>
                </div>
            `;
        } else {
            swapHtml = `
                <div class="swap-suggestion">
                    <span><strong>Heads up:</strong> Pickup + ${TIME_GUARD_CONFIG.eatWalkBufferMin}m eat/walk buffer (~${totalNeeded}m) exceeds your ${breakMinutes}m break.</span>
                </div>
            `;
        }
    }

    container.innerHTML = `
        <div class="timeline-header">
            <span class="timeline-title">${fits ? "Fits Your Break Window" : "Exceeds Your Break Window"}</span>
            <span class="timeline-meta">~${estPrep}m prep + ${TIME_GUARD_CONFIG.eatWalkBufferMin}m walk · ${breakMinutes}m left</span>
        </div>
        <div class="timeline-track">
            <div class="timeline-fill ${fits ? "fits" : "tight"}" style="width: ${fillPercent}%;"></div>
        </div>
        <div class="timeline-milestones">
            <div class="timeline-node">
                <span>Order Now</span>
                <strong>${formatTime(now)}</strong>
            </div>
            <div class="timeline-node pickup">
                <span>Pickup</span>
                <strong>~${formatTime(pickupDate)}</strong>
            </div>
            <div class="timeline-node right">
                <span>Class</span>
                <strong>~${formatTime(classDate)}</strong>
            </div>
        </div>
        ${swapHtml}
    `;

    const swapBtn = container.querySelector(".swap-btn");
    if (swapBtn) {
        swapBtn.addEventListener("click", () => {
            swapCartItem(swapBtn.dataset.slow, swapBtn.dataset.fast);
        });
    }
}

// ================= NAVIGATION & PROFILE DROPDOWN =================
function showSection(tabName) {
    currentTab = tabName;

    document.querySelectorAll(".tab-section").forEach((section) => {
        section.classList.toggle("active", section.id === tabName);
    });

    document.querySelectorAll(".nav-tab").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.tab === tabName);
    });

    closeProfileDropdown();
    updateFloatingCartMeta();

    if (tabName === "orders") {
        loadMyOrders();
    } else if (tabName === "menu") {
        syncMenuFromAPI();
        loadCanteenStatus();
    }
}

function toggleProfileDropdown() {
    const dropdown = document.getElementById("profileDropdown");
    const trigger = document.getElementById("profileTrigger");
    if (!dropdown || !trigger) return;

    const isHidden = dropdown.classList.toggle("hidden");
    trigger.setAttribute("aria-expanded", String(!isHidden));
}

function closeProfileDropdown() {
    const dropdown = document.getElementById("profileDropdown");
    const trigger = document.getElementById("profileTrigger");
    if (!dropdown || !trigger) return;

    dropdown.classList.add("hidden");
    trigger.setAttribute("aria-expanded", "false");
}

document.addEventListener("click", (event) => {
    const menu = document.getElementById("profileMenu");
    if (menu && !menu.contains(event.target)) {
        closeProfileDropdown();
    }
});

document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
        closeProfileDropdown();
    }
});

// ================= FILTERING & SEARCH =================
function filterFood(category, clickedBtn) {
    activeCategory = String(category || "all").toLowerCase();

    document.querySelectorAll(".categories button").forEach((btn) => {
        const isActive = btn === clickedBtn;
        btn.classList.toggle("active", isActive);
        btn.setAttribute("aria-selected", String(isActive));
    });

    applyFilters();
}

function searchFood() {
    applyFilters();
}

function toggleFitsBreak() {
    const activeBreak = getActiveBreakWindow(new Date());
    if (!activeBreak.minutes) {
        showToast("Pick a break duration (10, 15, or 45 min) first.");
        return;
    }

    onlyFitsBreak = !onlyFitsBreak;
    const toggleBtn = document.getElementById("fitsBreakToggle");
    if (toggleBtn) {
        toggleBtn.classList.toggle("active", onlyFitsBreak);
        toggleBtn.setAttribute("aria-pressed", String(onlyFitsBreak));
    }

    applyFilters();
}

function applyFilters() {
    const query = (document.getElementById("searchInput")?.value || "").toLowerCase().trim();
    const activeBreak = getActiveBreakWindow(new Date());
    const cards = document.querySelectorAll(".food-card");
    let visibleCount = 0;

    cards.forEach((card) => {
        if (card.dataset.dbMissing === "1") {
            card.classList.add("hidden");
            return;
        }

        const itemName = card.dataset.item;
        const category = (card.dataset.category || "").toLowerCase();
        const searchable = (card.dataset.name || itemName).toLowerCase();

        const matchesCategory = activeCategory === "all" || category === activeCategory;
        const matchesSearch = !query || searchable.includes(query);
        const matchesBreak = !onlyFitsBreak || !activeBreak.minutes || itemFitsBreak(itemName, activeBreak.minutes);

        const isVisible = matchesCategory && matchesSearch && matchesBreak;
        card.classList.toggle("hidden", !isVisible);
        if (isVisible) visibleCount++;
    });

    const emptyState = document.getElementById("menuEmptyState");
    if (emptyState) {
        emptyState.classList.toggle("hidden", visibleCount > 0);
        if (visibleCount === 0) {
            const titleEl = document.getElementById("emptyStateTitle");
            const descEl = document.getElementById("emptyStateDesc");
            if (onlyFitsBreak && activeBreak.minutes) {
                titleEl.textContent = "No dishes fit this break";
                descEl.textContent = "Turn off 'Fits My Break' or pick a longer break window.";
            } else {
                titleEl.textContent = "No matching dishes";
                descEl.textContent = "Try searching another item or switch back to all categories.";
            }
        }
    }
}

function resetFilters() {
    activeCategory = "all";
    const searchInput = document.getElementById("searchInput");
    if (searchInput) searchInput.value = "";
    resetFitsBreakToggle();

    const categoryButtons = document.querySelectorAll(".categories button");
    categoryButtons.forEach((btn, idx) => {
        const isAll = idx === 0;
        btn.classList.toggle("active", isAll);
        btn.setAttribute("aria-selected", String(isAll));
    });

    applyFilters();
}

// ================= CART & QUANTITY CONTROLS =================
function updateCardStockBadge(itemName) {
    const stock = stockMap[itemName] ?? 0;
    const card = getFoodCard(itemName);
    if (!card) return;

    card.dataset.stock = String(stock);
    card.classList.toggle("out-of-stock-card", stock <= 0);

    const pill = card.querySelector(".stock-pill");
    if (pill) {
        pill.className = `stock-pill ${stock > 0 ? "in-stock" : "out-stock"}`;
        pill.innerHTML = `<span class="dot"></span>${stock > 0 ? `${stock} left` : "Sold Out"}`;
    }
}

function renderCardAction(itemName, price) {
    const slot = document.getElementById(getActionSlotId(itemName));
    if (!slot) return;

    const stock = stockMap[itemName] ?? 0;
    const qty = cart[itemName] ? cart[itemName].quantity : 0;

    if (stock <= 0) {
        slot.innerHTML = '<button type="button" class="out-of-stock-btn" disabled>Sold Out</button>';
        return;
    }

    if (qty <= 0) {
        const addBtn = document.createElement("button");
        addBtn.type = "button";
        addBtn.className = "add-btn";
        addBtn.textContent = "+ Add";
        addBtn.addEventListener("click", () => updateQuantity(itemName, price, 1));
        slot.replaceChildren(addBtn);
        return;
    }

    const stepper = document.createElement("div");
    stepper.className = "qty-control";

    const minusBtn = document.createElement("button");
    minusBtn.type = "button";
    minusBtn.className = "qty-btn";
    minusBtn.textContent = "−";
    minusBtn.addEventListener("click", () => updateQuantity(itemName, price, -1));

    const countSpan = document.createElement("span");
    countSpan.className = "qty-value";
    countSpan.textContent = String(qty);

    const plusBtn = document.createElement("button");
    plusBtn.type = "button";
    plusBtn.className = "qty-btn";
    plusBtn.textContent = "+";
    plusBtn.addEventListener("click", () => updateQuantity(itemName, price, 1));

    stepper.append(minusBtn, countSpan, plusBtn);
    slot.replaceChildren(stepper);
}

function updateQuantity(itemName, price, delta) {
    const availableStock = stockMap[itemName] ?? 0;
    const currentQty = cart[itemName] ? cart[itemName].quantity : 0;
    const nextQty = currentQty + delta;

    if (availableStock <= 0 && delta > 0) {
        showToast(`${itemName} is sold out.`);
        return;
    }

    if (nextQty > availableStock) {
        showToast(`Only ${availableStock} left for ${itemName}.`);
        return;
    }

    if (nextQty <= 0) {
        delete cart[itemName];
    } else {
        const currentPrice = menuMeta[itemName] ? menuMeta[itemName].price : price;
        cart[itemName] = { price: currentPrice, quantity: nextQty };
    }

    renderCardAction(itemName, menuMeta[itemName] ? menuMeta[itemName].price : price);
    renderCart();
}

function getCartTotals() {
    let totalItems = 0;
    let totalPricePaise = 0;

    Object.values(cart).forEach((entry) => {
        totalItems += entry.quantity;
        totalPricePaise += Math.round(Number(entry.price) * 100) * entry.quantity;
    });

    return { totalItems, totalPrice: totalPricePaise / 100 };
}

function getCheckoutButton() {
    return document.querySelector("#cartFooter button[onclick*='placeOrder']")
        || document.getElementById("placeOrderBtn");
}

function updateCheckoutButtonState() {
    const btn = getCheckoutButton();
    if (!btn) return;
    if (!btn.dataset.defaultText) {
        btn.dataset.defaultText = btn.textContent.trim();
    }

    if (isPlacingOrder) {
        btn.disabled = true;
        btn.textContent = "Placing Order...";
    } else if (!canteenStatus.is_open) {
        btn.disabled = true;
        btn.textContent = "Canteen Closed";
    } else {
        btn.disabled = false;
        btn.textContent = btn.dataset.defaultText;
    }
}

function renderCart() {
    const cartItemsEl = document.getElementById("cartItems");
    const cartFooterEl = document.getElementById("cartFooter");
    const { totalItems, totalPrice } = getCartTotals();

    document.getElementById("cartCount").textContent = totalItems;
    document.getElementById("navCartCount").textContent = totalItems;
    document.getElementById("total").textContent = formatMoney(totalPrice);
    document.getElementById("heroTotal").textContent = formatMoney(totalPrice);

    const itemNames = Object.keys(cart);
    if (itemNames.length === 0) {
        cartFooterEl.classList.add("hidden");
        cartItemsEl.innerHTML = `
            <div class="empty-state">
                <div class="empty-icon">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                        <circle cx="8" cy="21" r="1"/>
                        <circle cx="19" cy="21" r="1"/>
                        <path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/>
                    </svg>
                </div>
                <h3>Your cart is empty</h3>
                <p>Add fresh snacks, meals, or drinks from today's menu to get started.</p>
                <button type="button" class="empty-cta" onclick="showSection('menu')">Browse Today's Menu</button>
            </div>
        `;
        renderCheckoutTimeline();
        updateFloatingCartMeta();
        return;
    }

    cartFooterEl.classList.remove("hidden");
    cartItemsEl.innerHTML = "";

    itemNames.forEach((name) => {
        const entry = cart[name];
        const lineTotal = (Math.round(Number(entry.price) * 100) * entry.quantity) / 100;

        const row = document.createElement("div");
        row.className = "cart-item";
        row.innerHTML = `
            <div class="cart-item-info">
                <strong>${escapeHtml(name)}</strong>
                <span>₹${formatMoney(entry.price)} each</span>
            </div>
            <div class="cart-item-actions">
                <div class="qty-control">
                    <button type="button" class="qty-btn dec-btn">−</button>
                    <span class="qty-value">${entry.quantity}</span>
                    <button type="button" class="qty-btn inc-btn">+</button>
                </div>
                <strong class="cart-line-total">₹${formatMoney(lineTotal)}</strong>
            </div>
        `;

        row.querySelector(".dec-btn").addEventListener("click", () => updateQuantity(name, entry.price, -1));
        row.querySelector(".inc-btn").addEventListener("click", () => updateQuantity(name, entry.price, 1));
        cartItemsEl.appendChild(row);
    });

    updateCheckoutButtonState();
    renderCheckoutTimeline();
    updateFloatingCartMeta();
}

function updateFloatingCartMeta(now = new Date()) {
    const bar = document.getElementById("floatingCartBar");
    const textEl = document.getElementById("floatingCartText");
    const subEl = document.getElementById("floatingCartSub");
    if (!bar || !textEl || !subEl) return;

    const { totalItems, totalPrice } = getCartTotals();
    const shouldShow = currentTab === "menu" && totalItems > 0;

    bar.classList.toggle("show", shouldShow);
    textEl.textContent = `${totalItems} ${totalItems === 1 ? "item" : "items"} · ₹${formatMoney(totalPrice)}`;

    if (!canteenStatus.is_open) {
        subEl.textContent = "Canteen is currently closed";
    } else if (totalItems > 0) {
        const estPrep = estimateCartPrep();
        const readyTime = formatTime(addMinutes(now, estPrep));
        subEl.textContent = `Est. pickup ~${readyTime} (${estPrep}m prep)`;
    } else {
        subEl.textContent = "Ready for counter checkout";
    }
}

// ================= PLACE ORDER & ORDER TRACKING =================
async function placeOrder() {
    if (isPlacingOrder) return;

    if (!canteenStatus.is_open) {
        showToast("Canteen is currently closed.");
        return;
    }

    const itemNames = Object.keys(cart);
    if (itemNames.length === 0) {
        showToast("Your cart is empty.");
        return;
    }

    const itemsPayload = [];
    for (const name of itemNames) {
        const meta = menuMeta[name];
        if (!meta || !meta.id) {
            showToast(`Could not match ${name} with server menu. Please refresh.`);
            return;
        }
        itemsPayload.push({
            menu_item_id: meta.id,
            quantity: cart[name].quantity
        });
    }

    isPlacingOrder = true;
    updateCheckoutButtonState();

    try {
        const { ok, data } = await apiFetch("/api/orders", {
            method: "POST",
            body: JSON.stringify({ items: itemsPayload })
        });

        if (!ok || !data) {
            showToast((data && data.error) || "Could not place order. Please try again.");
            await Promise.all([syncMenuFromAPI(), loadCanteenStatus()]);
            return;
        }

        const placedDate = new Date(data.placed_at);
        const validPlaced = !Number.isNaN(placedDate.getTime()) ? placedDate : new Date();
        const readyAt = formatTime(addMinutes(validPlaced, Number(data.est_prep_minutes) || 5));

        cart = {};
        await Promise.all([
            syncMenuFromAPI(),
            loadMyOrders(true),
            loadCanteenStatus()
        ]);

        showToast(`Order placed! Token #${data.token_number} — ready ~${readyAt}`);
        showSection("orders");
    } catch (err) {
        if (!err.handled) {
            showToast("Network error while placing order. Please try again.");
        }
    } finally {
        isPlacingOrder = false;
        updateCheckoutButtonState();
    }
}

async function cancelOrder(orderId, tokenNumber) {
    if (!confirm(`Cancel Order Token #${tokenNumber}?`)) return;

    try {
        const { ok, data } = await apiFetch(`/api/orders/${orderId}/cancel`, {
            method: "PATCH"
        });
        if (!ok) {
            showToast((data && data.error) || "Could not cancel order.");
            await loadMyOrders(true);
            return;
        }

        showToast(`Order Token #${tokenNumber} cancelled.`);
        await Promise.all([
            syncMenuFromAPI(),
            loadMyOrders(true)
        ]);
    } catch (err) {
        if (!err.handled) {
            showToast("Failed to cancel order. Please try again.");
        }
    }
}

function getStatusBadgeStyle(statusKey) {
    if (statusKey === "ready") {
        return "background:#dcfce7;color:#166534;";
    }
    if (statusKey === "completed") {
        return "background:#e2e8f0;color:#334155;";
    }
    if (statusKey === "cancelled") {
        return "background:#fee2e2;color:#991b1b;";
    }
    return "";
}

function renderOrders() {
    const orderDetailsEl = document.getElementById("orderDetails");
    const badgeEl = document.getElementById("navOrderCount");
    if (badgeEl) badgeEl.textContent = orderHistory.length;
    if (!orderDetailsEl) return;

    if (orderHistory.length === 0) {
        orderDetailsEl.innerHTML = `
            <div class="empty-state">
                <div class="empty-icon">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z"/>
                        <path d="M12 22V12"/>
                        <polyline points="3.29 7 12 12 20.71 7"/>
                    </svg>
                </div>
                <h3>No orders yet</h3>
                <p>Once you place an order, you can monitor its kitchen status right here.</p>
                <button type="button" class="empty-cta" onclick="showSection('menu')">Browse Today's Menu</button>
            </div>
        `;
        return;
    }

    orderDetailsEl.innerHTML = orderHistory
        .map((order) => {
            const badgeStyle = getStatusBadgeStyle(order.statusKey);
            const timeLabel = order.statusKey === "cancelled"
                ? `Ordered: ${escapeHtml(order.placedAt)} · Cancelled`
                : order.statusKey === "completed"
                    ? `Ordered: ${escapeHtml(order.placedAt)} · Picked up`
                    : `Ordered: ${escapeHtml(order.placedAt)} · Est. Ready: ~${escapeHtml(order.readyAt)}`;

            const cancelBtn = order.statusKey === "preparing"
                ? `<button type="button" class="cancel-order-btn" data-id="${order.id}" data-token="${order.token}" style="margin-top:10px;padding:6px 12px;border:1px solid #fecaca;background:#fef2f2;color:#b91c1c;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;">Cancel Order</button>`
                : "";

            return `
                <div class="order-card">
                    <div class="order-card-top">
                        <strong>Token #${order.token}</strong>
                        <span class="status-badge" style="${badgeStyle}">${escapeHtml(order.status)}</span>
                    </div>
                    <p class="order-items-text">${escapeHtml(order.items)}</p>
                    <div class="order-card-meta">
                        <span>${timeLabel}</span>
                        <strong>₹${formatMoney(order.total)}</strong>
                    </div>
                    ${cancelBtn}
                </div>
            `;
        })
        .join("");

    orderDetailsEl.querySelectorAll(".cancel-order-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
            cancelOrder(Number(btn.dataset.id), Number(btn.dataset.token));
        });
    });
}

// ================= INITIALIZE =================
initUserProfile();
initMenuData();
initTimeGuard();
updateClockAndPeriod();
renderCart();
renderOrders();
applyFilters();
verifySessionAndLoad();

setInterval(updateClockAndPeriod, 30000);
setInterval(() => {
    if (document.hidden || !getAuthToken()) return;
    loadCanteenStatus();
    syncMenuFromAPI();
    loadMyOrders();
}, 15000);

document.addEventListener("visibilitychange", () => {
    if (!document.hidden && getAuthToken()) {
        loadCanteenStatus();
        syncMenuFromAPI();
        loadMyOrders();
    }
});