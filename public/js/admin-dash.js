let isCanteenOpen = true;
let currentToken = null;
let activeOrderFilter = "all";
let toastTimer;

let pendingOrders = [];
let completedOrders = [];
let menuItems = [];

const busyOrderIds = new Set();
const busyStockIds = new Set();
let isSyncing = false;
let isSimulatingOrder = false;
let hasLoadedOrdersOnce = false;
let knownOrderIds = new Set();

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

function formatTime(value) {
    const date = value ? new Date(value) : new Date();
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        hour12: true
    });
}

function setText(id, value) {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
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

function setActiveNav(clickedLink) {
    if (!clickedLink) return;
    document.querySelectorAll(".nav-link").forEach((link) => link.classList.remove("active"));
    clickedLink.classList.add("active");
}

function wireLogoutLinks() {
    document.querySelectorAll('a[href="index.html"]').forEach((link) => {
        const text = (link.textContent || "").toLowerCase();
        if (text.includes("logout") || text.includes("log out") || text.includes("sign out")) {
            link.addEventListener("click", (event) => {
                event.preventDefault();
                logout();
            });
        }
    });
}

// ================= API LOADERS =================
async function loadCanteenStatus() {
    const { ok, data } = await apiFetch("/api/canteen/status", { requireAuth: false });
    if (!ok || !data) return;

    isCanteenOpen = Boolean(data.is_open);
    const tokenNum = Number(data.current_token) || 0;
    currentToken = tokenNum > 0 ? tokenNum : null;

    const checkbox = document.getElementById("canteenStatusToggle");
    if (checkbox) checkbox.checked = isCanteenOpen;

    updateStatusUI();
    updateDashboardMetrics();
}

async function loadMenuItems() {
    const { ok, data } = await apiFetch("/api/menu", { requireAuth: false });
    if (!ok || !Array.isArray(data)) return;

    menuItems = data.map((item) => ({
        id: Number(item.id),
        name: item.name,
        category: item.category,
        emoji: item.emoji || "🍽️",
        price: Number(item.price) || 0,
        stock: Math.max(0, Number(item.stock) || 0),
        is_available: Boolean(item.is_available)
    }));

    renderStockGrid();
}

async function loadAdminOrders(suppressAlerts = false) {
    const { ok, status, data } = await apiFetch("/api/admin/orders");
    if (status === 403) {
        alert("Admin access required.");
        window.location.href = "index.html";
        return;
    }
    if (!ok || !Array.isArray(data)) return;

    const nextPending = [];
    const nextCompleted = [];
    const nextIds = new Set();
    const newTokens = [];

    data.forEach((order) => {
        const id = Number(order.id);
        const token = Number(order.token_number);
        const orderStatus = String(order.status || "").toLowerCase();
        const lineItems = Array.isArray(order.items) ? order.items : [];
        const itemsText = lineItems
            .map((it) => `${it.item_name} × ${it.quantity}`)
            .join(", ");

        nextIds.add(id);

        if (
            hasLoadedOrdersOnce &&
            !suppressAlerts &&
            !knownOrderIds.has(id) &&
            (orderStatus === "preparing" || orderStatus === "ready")
        ) {
            newTokens.push(token);
        }

        const mapped = {
            id,
            token,
            student: order.full_name || "Student",
            regNo: order.user_code || "—",
            department: order.department || "",
            items: itemsText || "—",
            lineItems: lineItems.map((it) => ({
                menu_item_id: Number(it.menu_item_id),
                name: it.item_name,
                qty: Number(it.quantity)
            })),
            total: Number(order.total_amount) || 0,
            time: formatTime(order.placed_at),
            completedAt: formatTime(order.updated_at || order.placed_at),
            status: orderStatus
        };

        if (orderStatus === "preparing" || orderStatus === "ready") {
            nextPending.push(mapped);
        } else if (orderStatus === "completed") {
            nextCompleted.push(mapped);
        }
    });

    // Queue order: oldest token first; completed log: newest token first
    nextPending.sort((a, b) => a.token - b.token);
    nextCompleted.sort((a, b) => b.token - a.token);

    pendingOrders = nextPending;
    completedOrders = nextCompleted;
    knownOrderIds = nextIds;
    hasLoadedOrdersOnce = true;

    renderOrders();
    renderCompletedOrders();
    updateDashboardMetrics();

    if (newTokens.length === 1) {
        showToast(`New order received — Token #${newTokens[0]}`);
    } else if (newTokens.length > 1) {
        showToast(`${newTokens.length} new orders received!`);
    }
}

async function refreshAllData(suppressAlerts = false) {
    if (isSyncing || !getAuthToken()) return;
    isSyncing = true;
    try {
        await Promise.all([
            loadCanteenStatus(),
            loadMenuItems(),
            loadAdminOrders(suppressAlerts)
        ]);
    } catch (err) {
        if (!err.handled) {
            console.error("Failed to sync admin dashboard:", err);
        }
    } finally {
        isSyncing = false;
    }
}

async function verifySessionAndLoad() {
    if (!getAuthToken()) {
        clearAuthAndRedirect();
        return;
    }

    try {
        const { ok, data } = await apiFetch("/api/auth/me");
        if (!ok || !data || !data.user) {
            clearAuthAndRedirect();
            return;
        }
        if (data.user.role !== "admin") {
            alert("Admin access required.");
            window.location.href = data.user.role === "student" ? "stu-dash.html" : "index.html";
            return;
        }

        localStorage.setItem("currentUser", JSON.stringify(data.user));
        localStorage.setItem("userRole", data.user.role);
        localStorage.setItem("adminId", data.user.user_code);
    } catch (err) {
        if (!err.handled) {
            showToast("Cannot reach the server. Check if node server.js is running.");
        }
        return;
    }

    await refreshAllData(true);
}

/* ================= OPEN / CLOSED TOGGLE ================= */
async function updateServerCanteenStatus(payload) {
    const { ok, data } = await apiFetch("/api/admin/canteen/status", {
        method: "PATCH",
        body: JSON.stringify(payload)
    });
    if (!ok || !data) {
        throw new Error((data && data.error) || "Failed to update canteen status.");
    }

    isCanteenOpen = Boolean(data.is_open);
    const tokenNum = Number(data.current_token) || 0;
    currentToken = tokenNum > 0 ? tokenNum : null;
    return data;
}

async function toggleCanteenStatus() {
    const checkbox = document.getElementById("canteenStatusToggle");
    if (!checkbox) return;

    const desiredOpen = checkbox.checked;
    checkbox.disabled = true;

    try {
        await updateServerCanteenStatus({ is_open: desiredOpen });
        updateStatusUI();
        showToast(isCanteenOpen ? "Canteen is now OPEN for orders." : "Canteen is now CLOSED.");
    } catch (err) {
        checkbox.checked = !desiredOpen;
        if (!err.handled) {
            showToast(err.message || "Could not update canteen status.");
        }
    } finally {
        checkbox.disabled = false;
    }
}

function triggerStatusToggle() {
    const checkbox = document.getElementById("canteenStatusToggle");
    if (!checkbox || checkbox.disabled) return;
    checkbox.checked = !checkbox.checked;
    toggleCanteenStatus();
}

function updateStatusUI() {
    const heroPill = document.getElementById("heroStatusPill");
    const switchText = document.getElementById("statusSwitchText");
    const kpiValue = document.getElementById("kpiStatusValue");
    const kpiBtn = document.getElementById("kpiStatusBtn");
    const kpiSub = document.getElementById("kpiStatusSub");

    if (isCanteenOpen) {
        if (heroPill) {
            heroPill.textContent = "● Canteen Open Now";
            heroPill.className = "portal-pill open";
        }
        if (switchText) {
            switchText.textContent = "OPEN";
            switchText.className = "status-open-text";
        }
        if (kpiValue) {
            kpiValue.textContent = "OPEN";
            kpiValue.className = "text-success";
        }
        if (kpiBtn) kpiBtn.textContent = "Close Canteen";
        if (kpiSub) kpiSub.textContent = "Accepting live student orders";
    } else {
        if (heroPill) {
            heroPill.textContent = "● Canteen Closed";
            heroPill.className = "portal-pill closed";
        }
        if (switchText) {
            switchText.textContent = "CLOSED";
            switchText.className = "status-closed-text";
        }
        if (kpiValue) {
            kpiValue.textContent = "CLOSED";
            kpiValue.className = "text-danger";
        }
        if (kpiBtn) kpiBtn.textContent = "Open Canteen";
        if (kpiSub) kpiSub.textContent = "New student orders paused";
    }
}

/* ================= KPI & TOKEN METRICS ================= */
function updateDashboardMetrics() {
    const completedCount = completedOrders.length;
    const pendingCount = pendingOrders.length;
    const readyCount = pendingOrders.filter((o) => o.status === "ready").length;
    const totalSalesPaise = completedOrders.reduce(
        (sum, order) => sum + Math.round(Number(order.total) * 100),
        0
    );
    const totalSales = totalSalesPaise / 100;
    const avgOrder = completedCount > 0 ? Math.round(totalSales / completedCount) : 0;

    setText("kpiCompletedCount", completedCount);
    setText("kpiPendingCount", pendingCount);
    setText("kpiReadyCount", readyCount);
    setText(
        "kpiTodaySales",
        Number.isInteger(totalSales)
            ? totalSales.toLocaleString("en-IN")
            : totalSales.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    );
    setText("kpiAvgOrder", avgOrder);
    setText("sidebarPendingCount", pendingCount);
    setText("completedLogBadge", completedCount);

    const tokenLabel = currentToken !== null ? `#${currentToken}` : "—";
    setText("heroCurrentToken", tokenLabel);
    setText("kpiCurrentToken", tokenLabel);
    setText("panelCurrentToken", tokenLabel);

    const currentOrder = currentToken !== null
        ? pendingOrders.find((o) => o.token === currentToken)
        : null;

    const nextOrder = currentToken !== null
        ? pendingOrders.find((o) => o.token > currentToken) || pendingOrders.find((o) => o.token !== currentToken)
        : pendingOrders[0];

    setText(
        "kpiNextTokenSub",
        nextOrder
            ? `Next in queue: #${nextOrder.token}`
            : pendingOrders.length > 0
                ? "Serving last order in queue"
                : "No tokens waiting"
    );

    setText(
        "tokenServingInfo",
        currentOrder
            ? `${currentOrder.student} (${currentOrder.regNo}) — ${currentOrder.status === "ready" ? "Ready at Counter" : "Preparing"}`
            : "Counter idle — ready for next token"
    );

    renderUpcomingTokens();
}

/* ================= TOKEN QUEUE CONTROLS ================= */
function renderUpcomingTokens() {
    const container = document.getElementById("upcomingTokensList");
    const countLabel = document.getElementById("queueCountLabel");

    if (countLabel) countLabel.textContent = `${pendingOrders.length} waiting`;
    if (!container) return;

    if (pendingOrders.length === 0) {
        container.innerHTML = '<span style="font-size:13px; color:#64748b;">Queue is clear.</span>';
        return;
    }

    container.innerHTML = pendingOrders
        .map((order) => `
            <button type="button"
                class="token-chip ${order.token === currentToken ? "active-chip" : ""}"
                onclick="selectToken(${order.token})">
                #${order.token} ${order.status === "ready" ? "• Ready" : ""}
            </button>
        `)
        .join("");
}

async function selectToken(tokenNum) {
    try {
        await updateServerCanteenStatus({ current_token: Number(tokenNum) });
        updateDashboardMetrics();
        showToast(`Now calling Token #${currentToken}`);
    } catch (err) {
        if (!err.handled) {
            showToast(err.message || "Could not update serving token.");
        }
    }
}

async function callNextToken() {
    if (pendingOrders.length === 0) {
        try {
            await updateServerCanteenStatus({ current_token: 0 });
        } catch {
            // Keep UI responsive even if reset call fails
        }
        currentToken = null;
        updateDashboardMetrics();
        showToast("No pending tokens in queue.");
        return;
    }

    let targetToken;
    if (currentToken === null) {
        targetToken = pendingOrders[0].token;
    } else {
        const nextOrder = pendingOrders.find((o) => o.token > currentToken);
        targetToken = nextOrder ? nextOrder.token : pendingOrders[0].token;
    }

    try {
        await updateServerCanteenStatus({ current_token: targetToken });
        updateDashboardMetrics();
        showToast(`Calling Token #${currentToken} to the pickup counter!`);
    } catch (err) {
        if (!err.handled) {
            showToast(err.message || "Could not advance token.");
        }
    }
}

function announceCurrentToken() {
    if (currentToken === null || pendingOrders.length === 0) {
        showToast("No active token to recall.");
        return;
    }
    showToast(`Recalling Token #${currentToken} for pickup.`);
}

/* ================= PENDING ORDERS MANAGEMENT ================= */
function filterOrders(status, clickedBtn) {
    activeOrderFilter = status;
    document.querySelectorAll(".filter-pills button").forEach((btn) => btn.classList.remove("active"));
    if (clickedBtn) clickedBtn.classList.add("active");
    renderOrders();
}

function renderOrders() {
    const container = document.getElementById("pendingOrdersList");
    if (!container) return;

    const query = (document.getElementById("orderSearchInput")?.value || "").toLowerCase().trim();

    const filtered = pendingOrders.filter((order) => {
        const matchesStatus = activeOrderFilter === "all" || order.status === activeOrderFilter;
        const matchesSearch =
            String(order.token).includes(query) ||
            order.student.toLowerCase().includes(query) ||
            order.regNo.toLowerCase().includes(query) ||
            order.items.toLowerCase().includes(query);
        return matchesStatus && matchesSearch;
    });

    if (filtered.length === 0) {
        container.innerHTML = '<p class="empty">No matching pending orders found.</p>';
        return;
    }

    container.innerHTML = filtered
        .map((order) => `
            <div class="order-card ${order.status === "ready" ? "ready" : ""}">
                <div class="order-card-top">
                    <div class="order-id-group">
                        <span class="token-tag">#${order.token}</span>
                        <div class="student-meta">
                            ${escapeHtml(order.student)}
                            <span>${escapeHtml(order.regNo)}</span>
                        </div>
                    </div>
                    <span class="status-badge ${order.status === "ready" ? "badge-ready" : "badge-preparing"}">
                        ${order.status === "ready" ? "Ready for Pickup" : "Preparing"}
                    </span>
                </div>

                <p class="order-items-text">${escapeHtml(order.items)}</p>

                <div class="order-card-bottom">
                    <div class="order-price-time">
                        <strong>₹${formatMoney(order.total)}</strong>
                        <span>Ordered at ${escapeHtml(order.time)}</span>
                    </div>
                    <div class="order-actions">
                        ${order.status === "preparing"
                            ? `<button type="button" class="btn-ready" onclick="markOrderReady(${order.token})">Mark Ready</button>`
                            : ""
                        }
                        <button type="button" class="btn-complete" onclick="completeOrder(${order.token})">Complete</button>
                        <button type="button" class="btn-cancel" onclick="cancelOrder(${order.token})">Cancel</button>
                    </div>
                </div>
            </div>
        `)
        .join("");
}

async function markOrderReady(tokenNum) {
    const order = pendingOrders.find((o) => o.token === tokenNum);
    if (!order || busyOrderIds.has(order.id)) return;

    busyOrderIds.add(order.id);
    try {
        const { ok, data } = await apiFetch(`/api/admin/orders/${order.id}/status`, {
            method: "PATCH",
            body: JSON.stringify({ status: "ready" })
        });
        if (!ok) {
            showToast((data && data.error) || "Could not mark order ready.");
            await refreshAllData(true);
            return;
        }

        await updateServerCanteenStatus({ current_token: tokenNum });
        await loadAdminOrders(true);
        showToast(`Token #${tokenNum} marked Ready and called to counter.`);
    } catch (err) {
        if (!err.handled) {
            showToast("Failed to update order status.");
        }
    } finally {
        busyOrderIds.delete(order.id);
    }
}

async function completeOrder(tokenNum) {
    const order = pendingOrders.find((o) => o.token === tokenNum);
    if (!order || busyOrderIds.has(order.id)) return;

    busyOrderIds.add(order.id);
    try {
        const { ok, data } = await apiFetch(`/api/admin/orders/${order.id}/status`, {
            method: "PATCH",
            body: JSON.stringify({ status: "completed" })
        });
        if (!ok) {
            showToast((data && data.error) || "Could not complete order.");
            await refreshAllData(true);
            return;
        }

        const wasCurrent = currentToken === tokenNum;
        await loadAdminOrders(true);

        if (wasCurrent) {
            const nextToken = pendingOrders.length > 0 ? pendingOrders[0].token : 0;
            try {
                await updateServerCanteenStatus({ current_token: nextToken });
                updateDashboardMetrics();
            } catch {
                // Keep completed state even if token reset fails
            }
        }

        showToast(`Token #${tokenNum} completed (+₹${formatMoney(order.total)} added to Today's Sales).`);
    } catch (err) {
        if (!err.handled) {
            showToast("Failed to complete order.");
        }
    } finally {
        busyOrderIds.delete(order.id);
    }
}

async function cancelOrder(tokenNum) {
    const order = pendingOrders.find((o) => o.token === tokenNum);
    if (!order || busyOrderIds.has(order.id)) return;
    if (!confirm(`Cancel Order Token #${tokenNum}? Stock will be restored automatically.`)) return;

    busyOrderIds.add(order.id);
    try {
        const { ok, data } = await apiFetch(`/api/admin/orders/${order.id}/status`, {
            method: "PATCH",
            body: JSON.stringify({ status: "cancelled" })
        });
        if (!ok) {
            showToast((data && data.error) || "Could not cancel order.");
            await refreshAllData(true);
            return;
        }

        const wasCurrent = currentToken === tokenNum;
        await Promise.all([
            loadAdminOrders(true),
            loadMenuItems()
        ]);

        if (wasCurrent) {
            const nextToken = pendingOrders.length > 0 ? pendingOrders[0].token : 0;
            try {
                await updateServerCanteenStatus({ current_token: nextToken });
                updateDashboardMetrics();
            } catch {
                // Keep cancelled state even if token reset fails
            }
        }

        showToast(`Token #${tokenNum} cancelled and stock restored.`);
    } catch (err) {
        if (!err.handled) {
            showToast("Failed to cancel order.");
        }
    } finally {
        busyOrderIds.delete(order.id);
    }
}

async function simulateNewOrder() {
    if (isSimulatingOrder) return;

    if (!isCanteenOpen) {
        showToast("Canteen is CLOSED. Open the canteen to accept new orders.");
        return;
    }

    const availableItems = menuItems.filter((item) => item.is_available && item.stock > 0);
    if (availableItems.length === 0) {
        showToast("All menu items are out of stock!");
        return;
    }

    const randomItem = availableItems[Math.floor(Math.random() * availableItems.length)];
    const qty = Math.min(randomItem.stock, Math.floor(Math.random() * 2) + 1);

    isSimulatingOrder = true;
    try {
        const { ok, data } = await apiFetch("/api/orders", {
            method: "POST",
            body: JSON.stringify({
                items: [{ menu_item_id: randomItem.id, quantity: qty }]
            })
        });

        if (!ok || !data) {
            showToast((data && data.error) || "Could not create test order.");
            return;
        }

        await Promise.all([
            loadMenuItems(),
            loadAdminOrders(true),
            loadCanteenStatus()
        ]);
        showToast(`Test order saved — Token #${data.token_number} (${randomItem.name} × ${qty})`);
    } catch (err) {
        if (!err.handled) {
            showToast("Failed to create test order.");
        }
    } finally {
        isSimulatingOrder = false;
    }
}

/* ================= MENU & STOCK CONTROL ================= */
function renderStockGrid() {
    const grid = document.getElementById("stockGrid");
    const availableCount = menuItems.filter((i) => i.is_available && i.stock > 0).length;

    setText("inStockItemsCount", availableCount);
    setText("totalMenuItemsCount", menuItems.length);
    if (!grid) return;

    if (menuItems.length === 0) {
        grid.innerHTML = '<p class="empty">No menu items found in database.</p>';
        return;
    }

    grid.innerHTML = menuItems
        .map((item, idx) => {
            const isInStock = item.is_available && item.stock > 0;
            const pillLabel = !item.is_available
                ? "Unavailable"
                : item.stock > 0
                    ? `${item.stock} left`
                    : "Sold Out";

            return `
                <div class="stock-card ${!isInStock ? "sold-out" : ""}">
                    <div class="stock-card-top">
                        <div class="stock-item-title">
                            <span class="stock-emoji">${escapeHtml(item.emoji)}</span>
                            <div>
                                <h3>${escapeHtml(item.name)}</h3>
                                <span>${escapeHtml(item.category)}</span>
                            </div>
                        </div>
                        <span class="stock-pill ${isInStock ? "in-stock" : "out-stock"}">
                            ${pillLabel}
                        </span>
                    </div>

                    <div class="stock-controls">
                        <span class="stock-price">₹${formatMoney(item.price)}</span>
                        <div class="stock-qty-group">
                            <button type="button" class="mini-btn" onclick="adjustStock(${idx}, -1)">−</button>
                            <strong>${item.stock}</strong>
                            <button type="button" class="mini-btn" onclick="adjustStock(${idx}, 5)">+5</button>
                        </div>
                    </div>
                </div>
            `;
        })
        .join("");
}

async function adjustStock(index, delta) {
    const item = menuItems[index];
    if (!item || busyStockIds.has(item.id)) return;

    const nextStock = Math.max(0, item.stock + delta);
    if (nextStock === item.stock) return;

    busyStockIds.add(item.id);
    try {
        const { ok, data } = await apiFetch(`/api/menu/${item.id}`, {
            method: "PATCH",
            body: JSON.stringify({ stock: nextStock })
        });
        if (!ok || !data) {
            showToast((data && data.error) || "Could not update stock.");
            return;
        }

        item.stock = Math.max(0, Number(data.stock) || 0);
        item.is_available = Boolean(data.is_available);
        renderStockGrid();
        showToast(`${item.name} stock updated to ${item.stock}.`);
    } catch (err) {
        if (!err.handled) {
            showToast("Failed to update stock.");
        }
    } finally {
        busyStockIds.delete(item.id);
    }
}

/* ================= COMPLETED ORDERS TABLE ================= */
function renderCompletedOrders() {
    const tbody = document.getElementById("completedOrdersBody");
    if (!tbody) return;

    if (completedOrders.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" class="empty">No orders completed yet today.</td></tr>';
        return;
    }

    tbody.innerHTML = completedOrders
        .map((order) => `
            <tr>
                <td><strong>#${order.token}</strong></td>
                <td>${escapeHtml(order.student)} <span style="color:#64748b; font-size:12px;">(${escapeHtml(order.regNo)})</span></td>
                <td>${escapeHtml(order.items)}</td>
                <td>${escapeHtml(order.completedAt)}</td>
                <td><strong>₹${formatMoney(order.total)}</strong></td>
                <td><span class="status-badge badge-completed">Completed</span></td>
            </tr>
        `)
        .join("");
}

/* ================= INITIALIZE ================= */
wireLogoutLinks();
updateStatusUI();
renderOrders();
renderCompletedOrders();
renderStockGrid();
updateDashboardMetrics();
verifySessionAndLoad();

setInterval(() => {
    if (document.hidden || !getAuthToken()) return;
    refreshAllData(false);
}, 10000);

document.addEventListener("visibilitychange", () => {
    if (!document.hidden && getAuthToken()) {
        refreshAllData(false);
    }
});