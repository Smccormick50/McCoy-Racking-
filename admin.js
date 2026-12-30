// Mc Racking — Admin page logic
// Gated by Firebase Authentication: only users with role="admin" can reach this page.

let adminState = {
  parts: [],
  users: [],
  userProfiles: [],   // Firebase Auth user profiles from users/{uid} — for the User Access tab
  locations: [],
  trucks: [],
  truckInventory: [],
  invoices: [],
  auditLog: [],
  deletions: [],
  receipts: [],
  meta: null
};

// ---------- Helpers --------------------------------------------------------

function qs(id) { return document.getElementById(id); }

function escapeHtml(text) {
  return String(text == null ? "" : text).replace(/[&<>"']/g, m => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;"
  }[m]));
}

function money(value) {
  return Number(value || 0).toLocaleString(undefined, { style: "currency", currency: "USD" });
}

function setConnectionStatus(text, cls) {
  const el = qs("connectionStatus");
  if (!el) return;
  el.textContent = text;
  el.className = "connection-status " + (cls || "");
}

// Returns the signed-in admin's display name (from Firestore profile).
// All audit log entries and edit timestamps are stamped with this.
function getAdminUser() {
  return (currentUserProfile && currentUserProfile.displayName) || "";
}

function requireAdminUser() {
  // Always true on the admin page — the gate already enforced auth + role.
  // Kept as a function so calls still work and gain explicit error context.
  if (!getAdminUser()) {
    showAdminMessage("Could not identify the signed-in admin. Please sign out and back in.", true);
    return false;
  }
  return true;
}

function showAdminMessage(text, isError) {
  const box = qs("adminMessage");
  if (!box) return;
  box.textContent = text;
  box.className = isError ? "message error" : "message success";
  setTimeout(() => { box.textContent = ""; box.className = "message"; }, 5000);
}

function formatWhen(ts) {
  if (!ts) return "—";
  // Firestore Timestamp object
  if (ts.toDate) return ts.toDate().toLocaleString();
  if (typeof ts === "number") return new Date(ts).toLocaleString();
  return String(ts);
}

// ---------- Audit log ------------------------------------------------------

async function recordAudit(action, target, details) {
  try {
    await db.collection("audit_log").add({
      timestamp: firebase.firestore.FieldValue.serverTimestamp(),
      admin: getAdminUser() || "(unknown)",
      action,
      target,
      details: details || {}
    });
  } catch (err) {
    console.error("Audit write failed:", err);
  }
}

// ---------- Firestore listeners --------------------------------------------

function attachAdminListeners() {
  db.collection("parts").onSnapshot(snap => {
    adminState.parts = [];
    // Always carry the Firestore doc id as `id`, even if the document body
    // didn't include it (PO-imported parts don't). Manually-added parts
    // happen to also store `id` inside the doc; d.data().id will match d.id
    // for those, so the spread order below keeps everything consistent.
    snap.forEach(d => adminState.parts.push({ ...d.data(), id: d.id }));
    adminState.parts.sort((a, b) => {
      const an = Number((a.id || "").replace("part-", "")) || 0;
      const bn = Number((b.id || "").replace("part-", "")) || 0;
      return an - bn;
    });
    renderPartsTable();
    populateReceivingDropdowns();
    populateSearchFilters();
    updateExportCounts();
    setConnectionStatus("Live", "connected");
  }, err => {
    console.error("Parts listener error:", err);
    setConnectionStatus("Connection error", "error");
  });

  db.collection("settings").doc("users").onSnapshot(doc => {
    adminState.users = (doc.exists && Array.isArray(doc.data().list)) ? doc.data().list.slice() : [];
    renderUsersList();
  });

  // Firebase Auth user profiles — drives the User Access tab
  db.collection("users").onSnapshot(snap => {
    adminState.userProfiles = [];
    snap.forEach(d => adminState.userProfiles.push({ uid: d.id, ...d.data() }));
    adminState.userProfiles.sort((a, b) =>
      (a.displayName || a.email || "").localeCompare(b.displayName || b.email || ""));
    renderUserAccessTable();
  }, err => {
    console.error("Users listener error:", err);
  });

  db.collection("settings").doc("locations").onSnapshot(doc => {
    const list = (doc.exists && Array.isArray(doc.data().list)) ? doc.data().list.slice() : [];
    adminState.locations = list
      .map(loc => (typeof loc === "string"
        ? { name: loc, phone: "", address: "", city: "", state: "", zip: "" }
        : Object.assign({ name: "", phone: "", address: "", city: "", state: "", zip: "" }, loc)))
      .filter(loc => loc.name)
      .sort((a, b) => a.name.localeCompare(b.name));
    renderLocationsList();
    populateSearchFilters();
  });

  db.collection("settings").doc("trucks").onSnapshot(doc => {
    const list = (doc.exists && Array.isArray(doc.data().list)) ? doc.data().list.slice() : [];
    adminState.trucks = list
      .map(t => (typeof t === "string"
        ? { name: t, driver: "", notes: "" }
        : Object.assign({ name: "", driver: "", notes: "" }, t)))
      .filter(t => t.name)
      .sort((a, b) => a.name.localeCompare(b.name));
    renderTrucksList();
    renderAdminTruckInventory();
    populateSearchFilters();
  });

  // Live listener: truck_inventory (for the Truck Inventory admin tab)
  db.collection("truck_inventory").onSnapshot(snap => {
    adminState.truckInventory = [];
    snap.forEach(d => adminState.truckInventory.push(Object.assign({ id: d.id }, d.data())));
    adminState.truckInventory.sort((a, b) =>
      (a.truck || "").localeCompare(b.truck || "") ||
      (a.rackingType || "").localeCompare(b.rackingType || "") ||
      (a.partName || "").localeCompare(b.partName || ""));
    renderAdminTruckInventory();
  }, err => {
    console.error("Truck inventory admin listener error:", err);
  });

  // Live listener: meta (invoice counter, for damage invoice numbering)
  db.collection("meta").doc("counters").onSnapshot(doc => {
    adminState.meta = doc.exists ? doc.data() : null;
  });

  db.collection("audit_log").orderBy("timestamp", "desc").limit(500).onSnapshot(snap => {
    adminState.auditLog = [];
    snap.forEach(d => adminState.auditLog.push({ id: d.id, ...d.data() }));
    renderAuditLog();
  });

  db.collection("deletions").orderBy("deletedAt", "desc").limit(10).onSnapshot(snap => {
    adminState.deletions = [];
    snap.forEach(d => adminState.deletions.push({ id: d.id, ...d.data() }));
    renderRecoveryTable();
  });

  db.collection("invoices").orderBy("createdAt", "desc").onSnapshot(snap => {
    adminState.invoices = [];
    snap.forEach(d => adminState.invoices.push(d.data()));
    updateExportCounts();
    renderArchivedMonths();
    populateSearchFilters();
  });

  db.collection("receipts").orderBy("date", "desc").onSnapshot(snap => {
    adminState.receipts = [];
    snap.forEach(d => adminState.receipts.push({ id: d.id, ...d.data() }));
    renderReceiptsTable();
  }, err => {
    console.error("Receipts listener error:", err);
  });

  // Note: Damage estimates (labor_rates, quotes) now live on the Risk & Safety page (safety.html / safety.js).
}

// ---------- PARTS tab ------------------------------------------------------

function renderPartsTable() {
  const body = qs("adminPartsBody");
  if (!adminState.parts.length) {
    body.innerHTML = `<tr><td colspan="7" class="muted" style="text-align:center;padding:20px;">No parts yet. Add one above.</td></tr>`;
    return;
  }
  body.innerHTML = adminState.parts.map(p => `
    <tr data-part-id="${escapeHtml(p.id)}">
      <td><input class="cell-edit" data-field="rackingType" type="text" value="${escapeHtml(p.rackingType || "")}"></td>
      <td><input class="cell-edit" data-field="name" type="text" value="${escapeHtml(p.name || "")}"></td>
      <td><input class="cell-edit" data-field="startingQuantity" type="number" min="0" step="1" value="${Number(p.startingQuantity || 0)}"></td>
      <td><input class="cell-edit" data-field="currentQuantity" type="number" min="0" step="1" value="${Number(p.currentQuantity || 0)}"></td>
      <td><input class="cell-edit" data-field="costEach" type="number" min="0" step="0.01" value="${Number(p.costEach || 0)}"></td>
      <td><input class="cell-edit" data-field="lowStockThreshold" type="number" min="0" step="1" value="${Number(p.lowStockThreshold || 0)}"></td>
      <td>
        <button type="button" class="danger" data-action="delete-part">Delete</button>
      </td>
    </tr>
  `).join("");

  // Wire up listeners on edits
  body.querySelectorAll("tr").forEach(tr => {
    const partId = tr.dataset.partId;
    tr.querySelectorAll("input.cell-edit").forEach(inp => {
      inp.addEventListener("change", () => savePartField(partId, inp.dataset.field, inp));
    });
    const delBtn = tr.querySelector('[data-action="delete-part"]');
    if (delBtn) delBtn.addEventListener("click", () => deletePart(partId));
  });
}

async function savePartField(partId, field, input) {
  if (!requireAdminUser()) {
    // Revert the input
    const part = adminState.parts.find(p => p.id === partId);
    if (part) input.value = part[field] != null ? part[field] : "";
    return;
  }

  const part = adminState.parts.find(p => p.id === partId);
  if (!part) return;
  const oldValue = part[field];
  let newValue = input.value;
  if (["startingQuantity", "currentQuantity", "costEach", "lowStockThreshold"].includes(field)) {
    newValue = Number(newValue);
    if (Number.isNaN(newValue)) { input.value = oldValue; return; }
  } else {
    newValue = String(newValue).trim();
    if (!newValue) {
      showAdminMessage(`${field} cannot be empty.`, true);
      input.value = oldValue;
      return;
    }
  }
  if (String(oldValue) === String(newValue)) return;

  // FIX #4: warn when changing name or cost — old invoices keep their original snapshot
  if (field === "name" || field === "costEach" || field === "rackingType") {
    const labelMap = { name: "name", costEach: "cost", rackingType: "racking type" };
    const proceed = confirm(
      `Heads up: changing this part's ${labelMap[field]} only affects future invoices.\n\n` +
      `Existing invoices will keep showing the original ${labelMap[field]} they were created with.\n\n` +
      `Continue?`
    );
    if (!proceed) { input.value = oldValue; return; }
  }

  try {
    await db.collection("parts").doc(partId).update({ [field]: newValue });
    await recordAudit("EDIT_PART", part.name, {
      partId, field, before: oldValue, after: newValue
    });
    showAdminMessage(`Saved: ${part.name} → ${field}`, false);
  } catch (err) {
    console.error("Save failed:", err);
    showAdminMessage("Save failed: " + err.message, true);
    input.value = oldValue;
  }
}

async function deletePart(partId) {
  if (!requireAdminUser()) return;
  const part = adminState.parts.find(p => p.id === partId);
  if (!part) return;
  if (!confirm(`Delete "${part.name}"?\n\nIt will be recoverable from the Recovery tab for a limited time.\n\nInvoices that reference this part will keep showing the part's name and price.`)) return;

  try {
    const batch = db.batch();
    batch.delete(db.collection("parts").doc(partId));

    // Record the deletion to the recovery log
    const deletionRef = db.collection("deletions").doc();
    batch.set(deletionRef, {
      type: "part",
      identifier: part.name,
      deletedAt: firebase.firestore.FieldValue.serverTimestamp(),
      deletedBy: getAdminUser() || "(unknown)",
      snapshot: stripUndefined(part)
    });

    await batch.commit();

    await recordAudit("DELETE_PART", part.name, { partId, partData: part });
    showAdminMessage(`Deleted: ${part.name} (recoverable from the Recovery tab)`, false);
  } catch (err) {
    console.error("Delete failed:", err);
    showAdminMessage("Delete failed: " + err.message, true);
  }
}

// Remove `undefined` recursively (Firestore rejects undefined, only null is allowed)
function stripUndefined(obj) {
  if (obj === undefined) return null;
  if (obj === null) return null;
  if (Array.isArray(obj)) return obj.map(stripUndefined);
  if (typeof obj === "object") {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v !== undefined) out[k] = stripUndefined(v);
    }
    return out;
  }
  return obj;
}

async function addNewPart(e) {
  e.preventDefault();
  if (!requireAdminUser()) return;

  const rackingType = qs("newPartRackingType").value.trim();
  const name = qs("newPartName").value.trim();
  const startingQuantity = Number(qs("newPartStartingQty").value || 0);
  const costEach = Number(qs("newPartCost").value || 0);
  const lowStockThreshold = Number(qs("newPartThreshold").value || 5);

  if (!rackingType || !name) { showAdminMessage("Racking Type and Item Name are required.", true); return; }

  // Generate new part id: find max numeric suffix among existing part-NN ids, +1
  let maxN = 0;
  adminState.parts.forEach(p => {
    const n = Number((p.id || "").replace("part-", "")) || 0;
    if (n > maxN) maxN = n;
  });
  const newId = `part-${maxN + 1}`;
  const partData = {
    id: newId,
    rackingType,
    name,
    startingQuantity,
    currentQuantity: startingQuantity,
    costEach,
    lowStockThreshold
  };

  try {
    await db.collection("parts").doc(newId).set(partData);
    await recordAudit("ADD_PART", name, { partId: newId, partData });
    qs("addPartForm").reset();
    qs("newPartStartingQty").value = "0";
    qs("newPartCost").value = "0";
    qs("newPartThreshold").value = "5";
    showAdminMessage(`Added part: ${name}`, false);
  } catch (err) {
    console.error("Add part failed:", err);
    showAdminMessage("Add failed: " + err.message, true);
  }
}

// ---------- USERS tab ------------------------------------------------------

function renderUsersList() {
  const ul = qs("adminUsersList");
  if (!adminState.users.length) {
    ul.innerHTML = `<li class="muted">No users yet. Add one above.</li>`;
    return;
  }
  const sorted = adminState.users.slice().sort((a, b) => a.localeCompare(b));
  ul.innerHTML = sorted.map(u => `
    <li>
      <span>${escapeHtml(u)}</span>
      <button type="button" class="danger" data-user="${escapeHtml(u)}">Remove</button>
    </li>
  `).join("");
  ul.querySelectorAll("button[data-user]").forEach(btn => {
    btn.addEventListener("click", () => removeUser(btn.dataset.user));
  });
}

async function addUser(e) {
  e.preventDefault();
  if (!requireAdminUser()) return;
  const name = qs("newUserName").value.trim();
  if (!name) return;
  if (adminState.users.includes(name)) {
    showAdminMessage("That user is already on the list.", true);
    return;
  }
  const newList = adminState.users.concat([name]);
  try {
    await db.collection("settings").doc("users").set({ list: newList });
    await recordAudit("ADD_USER", name, { user: name });
    qs("newUserName").value = "";
    showAdminMessage(`Added user: ${name}`, false);
  } catch (err) {
    console.error("Add user failed:", err);
    showAdminMessage("Add failed: " + err.message, true);
  }
}

async function removeUser(name) {
  if (!requireAdminUser()) return;
  if (!confirm(`Remove "${name}" from the user list?\n\nExisting invoices created by this user will still show their name.`)) return;
  const previousList = adminState.users.slice();
  const newList = adminState.users.filter(u => u !== name);
  try {
    await db.collection("settings").doc("users").set({ list: newList });
    await recordAudit("REMOVE_USER", name, { user: name, previousList });
    showAdminMessage(`Removed user: ${name}`, false);
  } catch (err) {
    console.error("Remove user failed:", err);
    showAdminMessage("Remove failed: " + err.message, true);
  }
}

// ---------- USER ACCESS tab (Firebase Auth profiles) -----------------------

function renderUserAccessTable() {
  const body = qs("adminUserAccessBody");
  if (!body) return;
  if (!adminState.userProfiles.length) {
    body.innerHTML = `<tr><td colspan="5" class="muted" style="text-align:center;padding:20px;">No user profiles found yet. Profiles are created at <code>users/{uid}</code> in Firestore when someone first signs in.</td></tr>`;
    return;
  }
  body.innerHTML = adminState.userProfiles.map(u => {
    const role = u.role || "warehouse";
    // Admins default to true (have access) unless safetyAccess is explicitly false.
    // Safety-role users always have access.
    // Warehouse users have access only when safetyAccess === true.
    let safetyChecked;
    if (role === "safety") safetyChecked = true;
    else if (role === "admin") safetyChecked = u.safetyAccess !== false;
    else safetyChecked = u.safetyAccess === true;

    // Lock the box only for safety-role users (who always need it to be on).
    // Admins can be denied explicitly; warehouse users can be granted.
    const safetyLocked = (role === "safety");
    const safetyTitle = role === "safety"
      ? "title='Safety-role users always have access'"
      : (role === "admin" ? "title='Uncheck to deny Risk & Safety access for this admin'" : "");
    return `
      <tr data-uid="${escapeHtml(u.uid)}">
        <td><strong>${escapeHtml(u.displayName || "—")}</strong></td>
        <td class="muted" style="font-size:13px;">${escapeHtml(u.email || "—")}</td>
        <td>
          <select class="ua-role">
            <option value="admin" ${role === "admin" ? "selected" : ""}>admin</option>
            <option value="warehouse" ${role === "warehouse" ? "selected" : ""}>warehouse</option>
            <option value="safety" ${role === "safety" ? "selected" : ""}>safety</option>
          </select>
        </td>
        <td style="text-align:center;">
          <input type="checkbox" class="ua-safety" ${safetyChecked ? "checked" : ""} ${safetyLocked ? "disabled" : ""} ${safetyTitle}>
        </td>
        <td class="muted" style="font-size:11px;font-family:monospace;">${escapeHtml(u.uid)}</td>
      </tr>
    `;
  }).join("");

  // Wire change handlers
  body.querySelectorAll("tr[data-uid]").forEach(tr => {
    const uid = tr.dataset.uid;
    const roleSel = tr.querySelector(".ua-role");
    const safetyCb = tr.querySelector(".ua-safety");
    if (roleSel) roleSel.addEventListener("change", () => saveUserRole(uid, roleSel));
    if (safetyCb) safetyCb.addEventListener("change", () => saveUserSafetyAccess(uid, safetyCb));
  });
}

async function saveUserRole(uid, select) {
  if (!requireAdminUser()) { renderUserAccessTable(); return; }
  const u = adminState.userProfiles.find(x => x.uid === uid);
  if (!u) return;
  const oldRole = u.role || "warehouse";
  const newRole = select.value;
  if (newRole === oldRole) return;

  // Guard against locking yourself out of admin
  if (currentUserProfile && currentUserProfile.uid === uid && newRole !== "admin") {
    if (!confirm(`WARNING: You're changing your OWN role from admin to "${newRole}".\n\nIf you confirm, you'll lose access to this page the next time you refresh. Proceed?`)) {
      renderUserAccessTable();
      return;
    }
  } else {
    if (!confirm(`Change role for ${u.displayName || u.email}?\n\n${oldRole} → ${newRole}\n\n` +
      (newRole === "safety" ? "Note: safety-role users see ONLY the Risk & Safety page.\n\n" : "") +
      (newRole === "admin" ? "Note: admins have full access including delete permissions.\n\n" : "") +
      "Proceed?")) {
      renderUserAccessTable();
      return;
    }
  }

  try {
    await db.collection("users").doc(uid).set({ role: newRole }, { merge: true });
    await recordAudit("CHANGE_USER_ROLE", u.displayName || u.email || uid, {
      uid, before: oldRole, after: newRole
    });
    showAdminMessage(`Role updated for ${u.displayName || u.email}: ${oldRole} → ${newRole}`, false);
  } catch (err) {
    console.error("Change role failed:", err);
    showAdminMessage("Change role failed: " + err.message, true);
    renderUserAccessTable();
  }
}

async function saveUserSafetyAccess(uid, checkbox) {
  if (!requireAdminUser()) { renderUserAccessTable(); return; }
  const u = adminState.userProfiles.find(x => x.uid === uid);
  if (!u) return;
  const role = u.role || "warehouse";
  const newValue = !!checkbox.checked;

  // Warn if an admin is revoking their own R&S access (not fatal, just informational)
  if (currentUserProfile && currentUserProfile.uid === uid && !newValue && role === "admin") {
    if (!confirm(`WARNING: You're turning OFF your own Risk & Safety access.\n\nAfter refresh, you'll lose access to the Risk & Safety page.\nYou'll still have full admin access to re-grant it.\n\nProceed?`)) {
      renderUserAccessTable();
      return;
    }
  }

  try {
    await db.collection("users").doc(uid).set({ safetyAccess: newValue }, { merge: true });
    await recordAudit("CHANGE_USER_SAFETY_ACCESS", u.displayName || u.email || uid, {
      uid, role, before: u.safetyAccess, after: newValue
    });
    const verb = (role === "admin" && !newValue) ? "REVOKED from admin" : (newValue ? "GRANTED to" : "REVOKED from");
    showAdminMessage(`Risk & Safety access ${verb} ${u.displayName || u.email}.`, false);
  } catch (err) {
    console.error("Change safety access failed:", err);
    showAdminMessage("Change failed: " + err.message, true);
    renderUserAccessTable();
  }
}

// ---------- LOCATIONS tab --------------------------------------------------

function renderLocationsList() {
  const body = qs("adminLocationsBody");
  if (!body) {
    // Old element fallback
    const ul = qs("adminLocationsList");
    if (ul) ul.innerHTML = `<li class="muted">Refresh the page to see the new editable locations table.</li>`;
    return;
  }
  if (!adminState.locations.length) {
    body.innerHTML = `<tr><td colspan="7" class="muted" style="text-align:center;padding:20px;">No locations yet. Add one above, or click "Import Default McCoy's Store List" to load the master list.</td></tr>`;
    return;
  }
  body.innerHTML = adminState.locations.map(loc => `
    <tr data-loc-name="${escapeHtml(loc.name)}">
      <td><strong>${escapeHtml(loc.name)}</strong></td>
      <td><input class="cell-edit loc-field" data-field="address" type="text" value="${escapeHtml(loc.address || "")}"></td>
      <td><input class="cell-edit loc-field" data-field="city"    type="text" value="${escapeHtml(loc.city || "")}"></td>
      <td><input class="cell-edit loc-field" data-field="state"   type="text" value="${escapeHtml(loc.state || "")}" maxlength="2" style="width:48px;text-transform:uppercase;"></td>
      <td><input class="cell-edit loc-field" data-field="zip"     type="text" value="${escapeHtml(loc.zip || "")}" style="width:90px;"></td>
      <td><input class="cell-edit loc-field" data-field="phone"   type="text" value="${escapeHtml(loc.phone || "")}" style="width:120px;"></td>
      <td><button type="button" class="danger" data-loc="${escapeHtml(loc.name)}">Remove</button></td>
    </tr>
  `).join("");

  body.querySelectorAll("tr[data-loc-name]").forEach(tr => {
    const locName = tr.dataset.locName;
    tr.querySelectorAll("input.loc-field").forEach(inp => {
      inp.addEventListener("change", () => saveLocationField(locName, inp.dataset.field, inp));
    });
    const removeBtn = tr.querySelector("button[data-loc]");
    if (removeBtn) removeBtn.addEventListener("click", () => removeLocation(locName));
  });
}

async function saveLocationField(locName, field, input) {
  if (!requireAdminUser()) {
    const loc = adminState.locations.find(l => l.name === locName);
    if (loc) input.value = loc[field] || "";
    return;
  }
  const loc = adminState.locations.find(l => l.name === locName);
  if (!loc) return;
  const oldValue = loc[field] || "";
  let newValue = String(input.value).trim();
  if (field === "state") newValue = newValue.toUpperCase();
  if (newValue === oldValue) return;

  const newList = adminState.locations.map(l =>
    l.name === locName ? Object.assign({}, l, { [field]: newValue }) : l
  );
  try {
    await db.collection("settings").doc("locations").set({ list: newList });
    await recordAudit("EDIT_LOCATION", locName, { location: locName, field, before: oldValue, after: newValue });
    showAdminMessage(`Saved ${field} for ${locName}`, false);
  } catch (err) {
    console.error("Save location field failed:", err);
    showAdminMessage("Save failed: " + err.message, true);
    input.value = oldValue;
  }
}

async function addLocation(e) {
  e.preventDefault();
  if (!requireAdminUser()) return;
  const name = qs("newLocationName").value.trim();
  if (!name) return;
  if (adminState.locations.some(l => l.name === name)) {
    showAdminMessage("That location is already on the list.", true);
    return;
  }
  const newLoc = {
    name,
    address: (qs("newLocationAddress") && qs("newLocationAddress").value || "").trim(),
    city:    (qs("newLocationCity") && qs("newLocationCity").value || "").trim(),
    state:   (qs("newLocationState") && qs("newLocationState").value || "").trim().toUpperCase(),
    zip:     (qs("newLocationZip") && qs("newLocationZip").value || "").trim(),
    phone:   (qs("newLocationPhone") && qs("newLocationPhone").value || "").trim()
  };
  const newList = adminState.locations.concat([newLoc]);
  try {
    await db.collection("settings").doc("locations").set({ list: newList });
    await recordAudit("ADD_LOCATION", name, { location: name });
    qs("addLocationForm").reset();
    showAdminMessage(`Added location: ${name}`, false);
  } catch (err) {
    console.error("Add location failed:", err);
    showAdminMessage("Add failed: " + err.message, true);
  }
}

async function removeLocation(name) {
  if (!requireAdminUser()) return;
  if (!confirm(`Remove "${name}" from the location list?\n\nExisting invoices for this location will still show it.`)) return;
  const previousList = adminState.locations.slice();
  const newList = adminState.locations.filter(l => l.name !== name);
  try {
    await db.collection("settings").doc("locations").set({ list: newList });
    await recordAudit("REMOVE_LOCATION", name, { location: name, previousList });
    showAdminMessage(`Removed location: ${name}`, false);
  } catch (err) {
    console.error("Remove location failed:", err);
    showAdminMessage("Remove failed: " + err.message, true);
  }
}

// Import the McCoy's master store list from data.js into Firestore.
// Existing matches get their address fields updated; new entries get added.
async function importDefaultLocations() {
  if (!requireAdminUser()) return;
  if (typeof STARTING_LOCATIONS === "undefined" || !Array.isArray(STARTING_LOCATIONS)) {
    showAdminMessage("Default store list isn't available.", true);
    return;
  }
  if (!confirm(`Import the McCoy's master store list (${STARTING_LOCATIONS.length} stores)?\n\n- Existing locations with matching names will be UPDATED with the master address info.\n- New stores will be ADDED.\n- Locations not in the master list will be KEPT untouched.\n\nProceed?`)) return;

  const existingMap = new Map(adminState.locations.map(l => [l.name, l]));
  let updated = 0, added = 0;

  for (const master of STARTING_LOCATIONS) {
    if (existingMap.has(master.name)) {
      const before = existingMap.get(master.name);
      existingMap.set(master.name, Object.assign({}, before, master));
      updated++;
    } else {
      existingMap.set(master.name, Object.assign({}, master));
      added++;
    }
  }

  const newList = [...existingMap.values()].sort((a, b) => a.name.localeCompare(b.name));
  try {
    await db.collection("settings").doc("locations").set({ list: newList });
    await recordAudit("IMPORT_LOCATIONS", "default master list", { added, updated });
    showAdminMessage(`Imported defaults: ${added} added, ${updated} updated.`, false);
  } catch (err) {
    console.error("Import locations failed:", err);
    showAdminMessage("Import failed: " + err.message, true);
  }
}


// ---------- TRUCKS tab -----------------------------------------------------

function renderTrucksList() {
  const body = qs("adminTrucksBody");
  if (!body) {
    // Old element fallback
    const ul = qs("adminTrucksList");
    if (ul) ul.innerHTML = `<li class="muted">Refresh the page to see the new editable trucks table.</li>`;
    return;
  }
  if (!adminState.trucks.length) {
    body.innerHTML = `<tr><td colspan="4" class="muted" style="text-align:center;padding:20px;">No trucks yet. Add one above.</td></tr>`;
    return;
  }
  body.innerHTML = adminState.trucks.map(t => `
    <tr data-truck-name="${escapeHtml(t.name)}">
      <td><strong>${escapeHtml(t.name)}</strong></td>
      <td><input class="cell-edit truck-field" data-field="driver" type="text" value="${escapeHtml(t.driver || "")}" placeholder="—"></td>
      <td><input class="cell-edit truck-field" data-field="notes"  type="text" value="${escapeHtml(t.notes || "")}"  placeholder="—"></td>
      <td><button type="button" class="danger" data-truck="${escapeHtml(t.name)}">Remove</button></td>
    </tr>
  `).join("");

  body.querySelectorAll("tr[data-truck-name]").forEach(tr => {
    const truckName = tr.dataset.truckName;
    tr.querySelectorAll("input.truck-field").forEach(inp => {
      inp.addEventListener("change", () => saveTruckField(truckName, inp.dataset.field, inp));
    });
    const removeBtn = tr.querySelector("button[data-truck]");
    if (removeBtn) removeBtn.addEventListener("click", () => removeTruck(truckName));
  });
}

async function saveTruckField(truckName, field, input) {
  if (!requireAdminUser()) {
    const truck = adminState.trucks.find(t => t.name === truckName);
    if (truck) input.value = truck[field] || "";
    return;
  }
  const truck = adminState.trucks.find(t => t.name === truckName);
  if (!truck) return;
  const oldValue = truck[field] || "";
  const newValue = String(input.value).trim();
  if (newValue === oldValue) return;

  const newList = adminState.trucks.map(t =>
    t.name === truckName ? Object.assign({}, t, { [field]: newValue }) : t
  );
  try {
    await db.collection("settings").doc("trucks").set({ list: newList });
    await recordAudit("EDIT_TRUCK", truckName, { truck: truckName, field, before: oldValue, after: newValue });
    showAdminMessage(`Saved ${field} for ${truckName}`, false);
  } catch (err) {
    console.error("Save truck field failed:", err);
    showAdminMessage("Save failed: " + err.message, true);
    input.value = oldValue;
  }
}

async function addTruck(e) {
  e.preventDefault();
  if (!requireAdminUser()) return;
  const name = qs("newTruckName").value.trim();
  if (!name) return;
  if (adminState.trucks.some(t => t.name === name)) {
    showAdminMessage("That truck is already on the list.", true);
    return;
  }
  const newTruck = {
    name,
    driver: (qs("newTruckDriver") && qs("newTruckDriver").value || "").trim(),
    notes:  (qs("newTruckNotes")  && qs("newTruckNotes").value  || "").trim()
  };
  const newList = adminState.trucks.concat([newTruck]).sort((a, b) => a.name.localeCompare(b.name));
  try {
    await db.collection("settings").doc("trucks").set({ list: newList });
    await recordAudit("ADD_TRUCK", name, { truck: name });
    qs("addTruckForm").reset();
    showAdminMessage(`Added truck: ${name}`, false);
  } catch (err) {
    console.error("Add truck failed:", err);
    showAdminMessage("Add failed: " + err.message, true);
  }
}

async function removeTruck(name) {
  if (!requireAdminUser()) return;
  if (!confirm(`Remove "${name}" from the truck dropdown?\n\nExisting truck inventory and invoices will still keep this truck name. If this truck still has inventory, move or use that inventory before removing it from the active list.`)) return;
  const previousList = adminState.trucks.slice();
  const newList = adminState.trucks.filter(t => t.name !== name);
  try {
    await db.collection("settings").doc("trucks").set({ list: newList });
    await recordAudit("REMOVE_TRUCK", name, { truck: name, previousList });
    showAdminMessage(`Removed truck: ${name}`, false);
  } catch (err) {
    console.error("Remove truck failed:", err);
    showAdminMessage("Remove failed: " + err.message, true);
  }
}

// ---------- TRUCK INVENTORY tab (admin) ------------------------------------

const DAMAGE_LOCATION_NAME = "730 Store Development";

function renderAdminTruckInventory() {
  const container = qs("adminTruckInvContainer");
  if (!container) return;

  // Build map: truckName -> rows[]
  const byTruck = new Map();
  for (const row of adminState.truckInventory) {
    if (Number(row.quantity || 0) <= 0) continue;
    const name = row.truck || "";
    if (!byTruck.has(name)) byTruck.set(name, []);
    byTruck.get(name).push(row);
  }

  // All known trucks (settings + any unknown ones from inventory)
  const allTruckNames = new Set();
  for (const t of adminState.trucks) allTruckNames.add(t.name);
  for (const name of byTruck.keys()) allTruckNames.add(name);

  if (!allTruckNames.size) {
    container.innerHTML = `<p class="muted">No trucks set up yet. Add trucks in the Trucks tab first.</p>`;
    return;
  }

  const truckNames = [...allTruckNames].sort((a, b) => a.localeCompare(b));

  container.innerHTML = truckNames.map(truckName => {
    const items = (byTruck.get(truckName) || []).slice().sort((a, b) =>
      (a.rackingType || "").localeCompare(b.rackingType || "") ||
      (a.partName || "").localeCompare(b.partName || ""));

    const truckInfo = adminState.trucks.find(t => t.name === truckName) || { driver: "", notes: "" };
    const totalQty = items.reduce((s, r) => s + Number(r.quantity || 0), 0);
    const totalValue = items.reduce((s, r) => s + Number(r.quantity || 0) * Number(r.costEach || 0), 0);

    const header = truckInfo.driver
      ? `<strong>${escapeHtml(truckName)}</strong> <span class="muted">— ${escapeHtml(truckInfo.driver)}</span>`
      : `<strong>${escapeHtml(truckName)}</strong>`;

    if (!items.length) {
      return `
        <div class="truck-card">
          <h3 style="margin:0 0 4px;">${header}</h3>
          <p class="muted" style="margin:0;">Empty — no inventory currently loaded.</p>
        </div>
      `;
    }

    return `
      <div class="truck-card">
        <h3 style="margin:0 0 4px;">${header}</h3>
        <p class="muted" style="margin:0 0 8px;">${totalQty} item${totalQty === 1 ? "" : "s"} on board · <strong>${money(totalValue)}</strong> total value</p>
        <div class="table-wrap">
          <table class="truck-inv-table">
            <thead>
              <tr>
                <th>Racking Type</th>
                <th>Item / Part</th>
                <th style="text-align:right;">Qty</th>
                <th style="text-align:right;">Cost</th>
                <th style="text-align:right;">Value</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${items.map(r => {
                const qty = Number(r.quantity || 0);
                const cost = Number(r.costEach || 0);
                const safeTruck = escapeHtml(truckName);
                const safePartId = escapeHtml(r.partId || "");
                return `
                  <tr data-truck="${safeTruck}" data-part="${safePartId}">
                    <td>${escapeHtml(r.rackingType || "")}</td>
                    <td>${escapeHtml(r.partName || "")}</td>
                    <td style="text-align:right;">
                      <input class="cell-edit truck-qty-edit" type="number" min="0" step="1" value="${qty}" style="width:70px;text-align:right;">
                    </td>
                    <td style="text-align:right;">${money(cost)}</td>
                    <td style="text-align:right;">${money(qty * cost)}</td>
                    <td>
                      <div class="action-buttons">
                        <button type="button" class="secondary" data-action="return">Return to Warehouse</button>
                        ${currentUserProfile && currentUserProfile.isAdmin
                          ? `<button type="button" class="danger" data-action="damage">Invoice Damage</button>`
                          : ""}
                      </div>
                    </td>
                  </tr>
                `;
              }).join("")}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }).join("");

  // Wire up edit + action buttons
  container.querySelectorAll("tr[data-truck]").forEach(tr => {
    const truckName = tr.dataset.truck;
    const partId = tr.dataset.part;
    const qtyInput = tr.querySelector("input.truck-qty-edit");
    if (qtyInput) {
      qtyInput.addEventListener("change", () => saveTruckInventoryQty(truckName, partId, qtyInput));
    }
    const returnBtn = tr.querySelector("button[data-action='return']");
    if (returnBtn) returnBtn.addEventListener("click", () => returnTruckItemToWarehouse(truckName, partId));
    const damageBtn = tr.querySelector("button[data-action='damage']");
    if (damageBtn) damageBtn.addEventListener("click", () => invoiceTruckDamage(truckName, partId));
  });
}

// Manually adjust the quantity on a truck. Logs an adjustment movement.
async function saveTruckInventoryQty(truckName, partId, input) {
  if (!requireAdminUser()) {
    input.value = getTruckRow(truckName, partId)?.quantity ?? 0;
    return;
  }
  const row = getTruckRow(truckName, partId);
  if (!row) return;
  const oldQty = Number(row.quantity || 0);
  const newQty = Math.max(0, Math.floor(Number(input.value || 0)));
  if (newQty === oldQty) return;
  if (!confirm(`Adjust ${row.partName} on ${truckName}?\n\nFrom ${oldQty} to ${newQty}\n\nThis is a manual adjustment — warehouse inventory will NOT change. Use "Return to Warehouse" if you want to move stock back instead.`)) {
    input.value = oldQty;
    return;
  }
  const user = getAdminUser();
  try {
    const now = firebase.firestore.FieldValue.serverTimestamp();
    const truckRef = db.collection("truck_inventory").doc(row.id);
    await truckRef.set({ quantity: newQty, updatedAt: now }, { merge: true });
    await db.collection("inventory_movements").add({
      timestamp: now,
      type: "TRUCK_ADJUSTMENT",
      truck: truckName,
      partId,
      partName: row.partName || "",
      rackingType: row.rackingType || "",
      quantityChange: newQty - oldQty,
      truckBeforeQuantity: oldQty,
      truckAfterQuantity: newQty,
      user
    });
    await recordAudit("ADJUST_TRUCK_QTY", `${truckName} / ${row.partName}`, {
      truck: truckName, partId, before: oldQty, after: newQty
    });
    showAdminMessage(`Adjusted ${row.partName} on ${truckName}: ${oldQty} → ${newQty}`, false);
  } catch (err) {
    console.error("Adjust truck qty failed:", err);
    showAdminMessage("Adjustment failed: " + err.message, true);
    input.value = oldQty;
  }
}

function getTruckRow(truckName, partId) {
  return adminState.truckInventory.find(r => r.truck === truckName && r.partId === partId);
}

// Move qty from a truck back to warehouse stock (warehouse currentQuantity goes up).
async function returnTruckItemToWarehouse(truckName, partId) {
  const row = getTruckRow(truckName, partId);
  if (!row) return;
  const currentQty = Number(row.quantity || 0);
  if (currentQty <= 0) {
    showAdminMessage("Nothing on the truck to return.", true);
    return;
  }
  const answer = prompt(
    `Return ${row.partName} from ${truckName} to warehouse.\n\nCurrently on truck: ${currentQty}\n\nHow many to return? (Enter a number from 1 to ${currentQty}, or 0 / cancel to abort.)`,
    String(currentQty)
  );
  if (answer === null) return;
  const qtyReturn = Math.floor(Number(answer));
  if (!qtyReturn || qtyReturn <= 0) return;
  if (qtyReturn > currentQty) {
    showAdminMessage(`Can't return more than what's on the truck (${currentQty}).`, true);
    return;
  }
  const user = getAdminUser();
  try {
    await db.runTransaction(async tx => {
      const now = firebase.firestore.FieldValue.serverTimestamp();
      const partRef = db.collection("parts").doc(partId);
      const truckRef = db.collection("truck_inventory").doc(row.id);

      // === reads
      const partDoc = await tx.get(partRef);
      const truckDoc = await tx.get(truckRef);
      if (!partDoc.exists) throw new Error("Part no longer exists.");
      if (!truckDoc.exists) throw new Error("Truck inventory entry no longer exists.");
      const part = partDoc.data();
      const warehouseBefore = Number(part.currentQuantity || 0);
      const truckBefore = Number(truckDoc.data().quantity || 0);
      if (truckBefore < qtyReturn) throw new Error(`Truck only has ${truckBefore} now (someone else may have changed it). Try again.`);

      // === writes
      tx.update(partRef, { currentQuantity: warehouseBefore + qtyReturn, updatedAt: now });
      tx.set(truckRef, { quantity: truckBefore - qtyReturn, updatedAt: now }, { merge: true });
      tx.set(db.collection("inventory_movements").doc(), {
        timestamp: now,
        type: "TRUCK_TO_WAREHOUSE",
        truck: truckName,
        partId,
        partName: part.name || "",
        rackingType: part.rackingType || "",
        quantityChange: qtyReturn,
        beforeQuantity: warehouseBefore,
        afterQuantity: warehouseBefore + qtyReturn,
        truckBeforeQuantity: truckBefore,
        truckAfterQuantity: truckBefore - qtyReturn,
        user
      });
      tx.set(db.collection("audit_log").doc(), {
        timestamp: now,
        admin: user,
        action: "RETURN_TO_WAREHOUSE",
        target: `${truckName} / ${part.name || partId}`,
        details: { truck: truckName, partId, qtyReturned: qtyReturn }
      });
    });
    showAdminMessage(`Returned ${qtyReturn} × ${row.partName} from ${truckName} to warehouse.`, false);
  } catch (err) {
    console.error("Return to warehouse failed:", err);
    showAdminMessage("Return failed: " + err.message, true);
  }
}

// Write off damaged items from a truck. Creates a real invoice billed to
// "730 Store Development", deducts from truck inventory, and flags it as a damage invoice.
async function invoiceTruckDamage(truckName, partId) {
  if (!requireAdminUser()) return;
  const row = getTruckRow(truckName, partId);
  if (!row) return;
  const currentQty = Number(row.quantity || 0);
  if (currentQty <= 0) {
    showAdminMessage("Nothing on the truck to write off.", true);
    return;
  }
  const answer = prompt(
    `Write off damaged ${row.partName} from ${truckName}.\n\nCurrently on truck: ${currentQty}\n\nHow many are damaged? (Enter a number from 1 to ${currentQty}.)\n\nThis creates a DAMAGE WRITE-OFF invoice billed to "${DAMAGE_LOCATION_NAME}".`,
    "1"
  );
  if (answer === null) return;
  const qtyDamaged = Math.floor(Number(answer));
  if (!qtyDamaged || qtyDamaged <= 0) return;
  if (qtyDamaged > currentQty) {
    showAdminMessage(`Can't write off more than what's on the truck (${currentQty}).`, true);
    return;
  }
  const reason = prompt(`(Optional) Brief reason for the damage write-off:`, "Damaged in transit");
  if (reason === null) return; // user cancelled
  if (!confirm(`Confirm DAMAGE WRITE-OFF\n\nTruck: ${truckName}\nPart: ${row.partName}\nQuantity: ${qtyDamaged}\nValue: ${money(qtyDamaged * Number(row.costEach || 0))}\nBilled to: ${DAMAGE_LOCATION_NAME}\nReason: ${reason || "(none)"}\n\nProceed?`)) return;

  const user = getAdminUser();
  const damageLocation = adminState.locations.find(l => l.name === DAMAGE_LOCATION_NAME);
  const locationDetails = damageLocation
    ? { name: damageLocation.name, phone: damageLocation.phone || "", address: damageLocation.address || "", city: damageLocation.city || "", state: damageLocation.state || "", zip: damageLocation.zip || "" }
    : { name: DAMAGE_LOCATION_NAME, phone: "", address: "", city: "", state: "", zip: "" };

  try {
    const result = await db.runTransaction(async tx => {
      const now = firebase.firestore.FieldValue.serverTimestamp();
      const counterRef = db.collection("meta").doc("counters");
      const truckRef = db.collection("truck_inventory").doc(row.id);

      // === reads
      const counterDoc = await tx.get(counterRef);
      const truckDoc = await tx.get(truckRef);
      const current = counterDoc.exists ? Number(counterDoc.data().nextInvoiceNumber || 10001) : 10001;
      if (!truckDoc.exists) throw new Error("Truck inventory entry no longer exists.");
      const truckBefore = Number(truckDoc.data().quantity || 0);
      if (truckBefore < qtyDamaged) throw new Error(`Truck only has ${truckBefore} now (someone else may have changed it).`);
      const cost = Number(truckDoc.data().costEach || 0);

      const invoiceNumber = `INV-${current}`;
      const invoiceRef = db.collection("invoices").doc(invoiceNumber);

      const lineItem = {
        rackingType: row.rackingType || "",
        partId,
        partName: row.partName || "",
        quantityUsed: qtyDamaged,
        costEach: cost,
        total: qtyDamaged * cost
      };
      const total = lineItem.total;
      const isoDate = new Date().toISOString().slice(0, 10);

      // === writes
      tx.set(counterRef, { nextInvoiceNumber: current + 1 }, { merge: true });
      tx.set(truckRef, { quantity: truckBefore - qtyDamaged, updatedAt: now }, { merge: true });
      tx.set(invoiceRef, {
        invoiceNumber,
        date: isoDate,
        location: DAMAGE_LOCATION_NAME,
        locationDetails,
        truck: truckName,
        user,
        isDamageWriteOff: true,
        damageReason: reason || "",
        notes: reason ? `DAMAGE WRITE-OFF: ${reason}` : "DAMAGE WRITE-OFF",
        lineItems: [lineItem],
        total,
        createdAt: now,
        updatedAt: now
      });
      tx.set(db.collection("inventory_movements").doc(), {
        timestamp: now,
        type: "TRUCK_DAMAGE_WRITEOFF",
        invoiceNumber,
        truck: truckName,
        partId,
        partName: row.partName || "",
        rackingType: row.rackingType || "",
        quantityChange: -qtyDamaged,
        truckBeforeQuantity: truckBefore,
        truckAfterQuantity: truckBefore - qtyDamaged,
        user,
        location: DAMAGE_LOCATION_NAME,
        reason
      });
      tx.set(db.collection("audit_log").doc(), {
        timestamp: now,
        admin: user,
        action: "DAMAGE_WRITEOFF",
        target: invoiceNumber,
        details: { truck: truckName, partId, partName: row.partName, qty: qtyDamaged, value: total, reason }
      });

      return { invoiceNumber, total };
    });
    showAdminMessage(`Damage invoice ${result.invoiceNumber} created (${money(result.total)}).`, false);
  } catch (err) {
    console.error("Damage write-off failed:", err);
    showAdminMessage("Damage write-off failed: " + err.message, true);
  }
}

// ---------- RECOVERY tab ---------------------------------------------------

function renderRecoveryTable() {
  const body = qs("recoveryBody");
  if (!body) return;
  if (!adminState.deletions.length) {
    body.innerHTML = `<tr><td colspan="6" class="muted" style="text-align:center;padding:20px;">No recent deletions. When invoices or parts are deleted, they will appear here for a limited time.</td></tr>`;
    return;
  }
  body.innerHTML = adminState.deletions.map(d => {
    const summary = buildDeletionSummary(d);
    return `
      <tr>
        <td>${escapeHtml(formatWhen(d.deletedAt))}</td>
        <td><strong>${escapeHtml(d.type || "")}</strong></td>
        <td>${escapeHtml(d.identifier || "")}</td>
        <td>${escapeHtml(d.deletedBy || "—")}</td>
        <td>${summary}</td>
        <td>
          <button type="button" data-restore="${escapeHtml(d.id)}">Restore</button>
        </td>
      </tr>
    `;
  }).join("");

  body.querySelectorAll("button[data-restore]").forEach(btn => {
    btn.addEventListener("click", () => restoreDeletion(btn.dataset.restore));
  });
}

function buildDeletionSummary(d) {
  const snap = d.snapshot || {};
  if (d.type === "invoice") {
    const lines = Array.isArray(snap.lineItems) ? snap.lineItems.length : 1;
    return `${lines} line item(s), total ${money(snap.total)}<br><span class="muted" style="font-size:12px;">${escapeHtml(snap.location || "")}</span>`;
  }
  if (d.type === "part") {
    return `${escapeHtml(snap.rackingType || "")} · qty ${Number(snap.currentQuantity || 0)} @ ${money(snap.costEach)}`;
  }
  return "";
}

async function restoreDeletion(deletionId) {
  if (!requireAdminUser()) return;
  const d = adminState.deletions.find(x => x.id === deletionId);
  if (!d) return;
  if (d.type === "invoice") return restoreInvoiceDeletion(d);
  if (d.type === "part")    return restorePartDeletion(d);
  showAdminMessage("Unknown deletion type.", true);
}

async function restoreInvoiceDeletion(d) {
  const snap = d.snapshot || {};
  const invoiceNumber = snap.invoiceNumber || d.identifier;

  // Confirm: restoring will RE-DEDUCT inventory
  const lines = Array.isArray(snap.lineItems) ? snap.lineItems : [];
  if (!confirm(`Restore invoice ${invoiceNumber}?\n\nThis will:\n• Re-create the invoice with its original data\n• Re-deduct ${lines.length} line item(s) from inventory\n\nProceed?`)) return;

  // Check inventory availability — if a part isn't in stock anymore, refuse
  const requestedByPart = new Map();
  for (const l of lines) {
    requestedByPart.set(l.partId, (requestedByPart.get(l.partId) || 0) + Number(l.quantityUsed || 0));
  }
  const shortages = [];
  for (const [partId, requested] of requestedByPart.entries()) {
    const part = adminState.parts.find(p => p.id === partId);
    if (!part) {
      shortages.push(`Part "${(lines.find(l=>l.partId===partId)||{}).partName||partId}" no longer exists in inventory.`);
    } else if (Number(part.currentQuantity || 0) < requested) {
      shortages.push(`${part.name}: need ${requested}, only ${part.currentQuantity} on hand.`);
    }
  }
  if (shortages.length) {
    showAdminMessage("Cannot restore — inventory shortage:\n" + shortages.join("\n"), true);
    return;
  }

  // Also refuse if the invoice number is somehow back already
  try {
    const existing = await db.collection("invoices").doc(invoiceNumber).get();
    if (existing.exists) {
      showAdminMessage(`Cannot restore — an invoice with number ${invoiceNumber} already exists.`, true);
      return;
    }
  } catch (err) {
    console.error("Existence check failed:", err);
  }

  try {
    const batch = db.batch();

    // Deduct inventory (atomic, race-safe)
    for (const [partId, requested] of requestedByPart.entries()) {
      batch.update(db.collection("parts").doc(partId), {
        currentQuantity: firebase.firestore.FieldValue.increment(-requested)
      });
    }

    // Re-create the invoice (use server timestamps for the restore moment so it sorts naturally;
    // preserve the original `date` text and add a `restoredAt` for clarity)
    const now = firebase.firestore.FieldValue.serverTimestamp();
    const restored = Object.assign({}, snap, {
      restoredAt: now,
      restoredBy: getAdminUser() || "(unknown)",
      // updatedAt should reflect this restore action
      updatedAt: now
    });
    // Strip any leftover editing lock fields from the snapshot (deleted invoices shouldn't
    // come back locked). We can't use FieldValue.delete() with set() — just don't include them.
    delete restored.editingBy;
    delete restored.editingSince;
    // If createdAt is missing for some reason, set it to now
    if (!restored.createdAt) restored.createdAt = now;

    batch.set(db.collection("invoices").doc(invoiceNumber), restored);

    // Remove from deletions log
    batch.delete(db.collection("deletions").doc(d.id));

    await batch.commit();
    await recordAudit("RESTORE_INVOICE", invoiceNumber, { invoiceNumber, lineItemCount: lines.length });
    showAdminMessage(`Restored invoice ${invoiceNumber}.`, false);
  } catch (err) {
    console.error("Restore invoice failed:", err);
    showAdminMessage("Restore failed: " + err.message, true);
  }
}

async function restorePartDeletion(d) {
  const snap = d.snapshot || {};
  const partId = snap.id;
  const partName = snap.name || d.identifier;

  if (!partId) { showAdminMessage("Cannot restore — part snapshot is missing its id.", true); return; }

  // Check if a part with this id already exists
  try {
    const existing = await db.collection("parts").doc(partId).get();
    if (existing.exists) {
      showAdminMessage(`A part with id ${partId} already exists. Cannot overwrite.`, true);
      return;
    }
  } catch (err) {
    console.error("Existence check failed:", err);
  }

  if (!confirm(`Restore part "${partName}"?\n\nIt will be re-added to inventory with its original quantities.`)) return;

  try {
    const batch = db.batch();
    batch.set(db.collection("parts").doc(partId), snap);
    batch.delete(db.collection("deletions").doc(d.id));
    await batch.commit();
    await recordAudit("RESTORE_PART", partName, { partId, partData: snap });
    showAdminMessage(`Restored part: ${partName}`, false);
  } catch (err) {
    console.error("Restore part failed:", err);
    showAdminMessage("Restore failed: " + err.message, true);
  }
}

// ---------- EXPORT tab -----------------------------------------------------

function updateExportCounts() {
  const partsEl = qs("exportInventoryCount");
  if (partsEl) partsEl.textContent = adminState.parts.length;
  const invEl = qs("exportInvoicesCount");
  if (invEl) invEl.textContent = adminState.invoices.length;
}

function todayISO() {
  const d = new Date();
  const pad = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function exportInventoryToExcel() {
  if (typeof XLSX === "undefined") {
    showAdminMessage("Excel library failed to load. Check your internet connection and try again.", true);
    return;
  }
  if (!adminState.parts.length) {
    showAdminMessage("No parts to export.", true);
    return;
  }

  // Build sorted rows
  const rows = adminState.parts.slice().sort((a, b) => {
    // Sort by Racking Type then Item Name
    const rt = String(a.rackingType || "").localeCompare(String(b.rackingType || ""));
    if (rt !== 0) return rt;
    return String(a.name || "").localeCompare(String(b.name || ""));
  }).map(p => {
    const qty = Number(p.currentQuantity || 0);
    const cost = Number(p.costEach || 0);
    const threshold = Number(p.lowStockThreshold || 0);
    return {
      "Racking Type": p.rackingType || "",
      "Item / Part": p.name || "",
      "Starting Qty": Number(p.startingQuantity || 0),
      "Current Qty": qty,
      "Cost Each": cost,
      "Current Value": qty * cost,
      "Low Stock Threshold": threshold,
      "Status": qty <= threshold ? "LOW STOCK" : "OK",
      "Part ID": p.id || ""
    };
  });

  // Totals row
  const totalQty = rows.reduce((s, r) => s + r["Current Qty"], 0);
  const totalValue = rows.reduce((s, r) => s + r["Current Value"], 0);
  rows.push({});
  rows.push({
    "Racking Type": "TOTAL",
    "Current Qty": totalQty,
    "Current Value": totalValue
  });

  const ws = XLSX.utils.json_to_sheet(rows);
  // Reasonable column widths
  ws["!cols"] = [
    { wch: 18 }, // Racking Type
    { wch: 50 }, // Item / Part
    { wch: 12 }, // Starting Qty
    { wch: 12 }, // Current Qty
    { wch: 11 }, // Cost Each
    { wch: 14 }, // Current Value
    { wch: 18 }, // Low Stock Threshold
    { wch: 11 }, // Status
    { wch: 10 }  // Part ID
  ];

  // Format Cost Each and Current Value as currency where possible
  formatColumnAsCurrency(ws, rows.length, "E"); // Cost Each
  formatColumnAsCurrency(ws, rows.length, "F"); // Current Value

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Inventory");

  const filename = `mc-racking-inventory-${todayISO()}.xlsx`;
  XLSX.writeFile(wb, filename);
  showAdminMessage(`Downloaded: ${filename}`, false);
}

function exportInvoicesToExcel() {
  if (typeof XLSX === "undefined") {
    showAdminMessage("Excel library failed to load. Check your internet connection and try again.", true);
    return;
  }
  if (!adminState.invoices.length) {
    showAdminMessage("No invoices to export.", true);
    return;
  }

  // Sheet 1: Summary (one row per invoice)
  const summaryRows = adminState.invoices.map(inv => {
    const lines = Array.isArray(inv.lineItems) ? inv.lineItems : [];
    return {
      "Invoice #": inv.invoiceNumber || "",
      "Date": inv.date || "",
      "Last Edited": inv.lastEditedDate || "",
      "User": inv.user || "",
      "Location": inv.location || "",
      "Truck": inv.truck || "",
      "Line Items": lines.length,
      "Total": Number(inv.total || 0)
    };
  });

  const summaryTotal = summaryRows.reduce((s, r) => s + r["Total"], 0);
  summaryRows.push({});
  summaryRows.push({ "Invoice #": "TOTAL", "Total": summaryTotal });

  const wsSummary = XLSX.utils.json_to_sheet(summaryRows);
  wsSummary["!cols"] = [
    { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 18 },
    { wch: 22 }, { wch: 14 }, { wch: 10 }, { wch: 12 }
  ];
  formatColumnAsCurrency(wsSummary, summaryRows.length, "H"); // Total

  // Sheet 2: Line Items (one row per line item across ALL invoices)
  const lineRows = [];
  for (const inv of adminState.invoices) {
    const lines = Array.isArray(inv.lineItems) ? inv.lineItems : [];
    for (const l of lines) {
      lineRows.push({
        "Invoice #": inv.invoiceNumber || "",
        "Date": inv.date || "",
        "User": inv.user || "",
        "Location": inv.location || "",
        "Truck": inv.truck || "",
        "Racking Type": l.rackingType || "",
        "Item / Part": l.partName || "",
        "Qty Used": Number(l.quantityUsed || 0),
        "Cost Each": Number(l.costEach || 0),
        "Line Total": Number(l.total || 0)
      });
    }
  }

  const lineTotal = lineRows.reduce((s, r) => s + r["Line Total"], 0);
  lineRows.push({});
  lineRows.push({ "Invoice #": "TOTAL", "Line Total": lineTotal });

  const wsLines = XLSX.utils.json_to_sheet(lineRows);
  wsLines["!cols"] = [
    { wch: 12 }, { wch: 12 }, { wch: 18 }, { wch: 22 }, { wch: 14 },
    { wch: 18 }, { wch: 50 }, { wch: 10 }, { wch: 11 }, { wch: 12 }
  ];
  formatColumnAsCurrency(wsLines, lineRows.length, "I"); // Cost Each
  formatColumnAsCurrency(wsLines, lineRows.length, "J"); // Line Total

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, wsSummary, "Invoice Summary");
  XLSX.utils.book_append_sheet(wb, wsLines, "Line Items");

  const filename = `mc-racking-invoices-${todayISO()}.xlsx`;
  XLSX.writeFile(wb, filename);
  showAdminMessage(`Downloaded: ${filename} (${adminState.invoices.length} invoices, ${lineRows.length - 2} line items)`, false);
}

// ---------- ARCHIVED INVOICES tab -----------------------------------------

function currentMonthKeyAdmin() {
  const d = new Date();
  const pad = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

function invoiceMonthKeyAdmin(inv) {
  const d = inv && inv.date ? String(inv.date) : "";
  const iso = /^(\d{4})-(\d{2})-\d{2}$/.exec(d);
  if (iso) return `${iso[1]}-${iso[2]}`;
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(d);
  if (us) return `${us[3]}-${String(us[1]).padStart(2, "0")}`;
  const parsed = Date.parse(d);
  if (!Number.isNaN(parsed)) {
    const dt = new Date(parsed);
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}`;
  }
  return "";
}

function monthLabel(monthKey) {
  const m = /^(\d{4})-(\d{2})$/.exec(monthKey);
  if (!m) return monthKey;
  const months = ["January","February","March","April","May","June",
                  "July","August","September","October","November","December"];
  return `${months[Number(m[2]) - 1]} ${m[1]}`;
}

function groupArchivedInvoices() {
  const thisMonth = currentMonthKeyAdmin();
  const groups = new Map();
  for (const inv of adminState.invoices) {
    const key = invoiceMonthKeyAdmin(inv);
    if (!key || key === thisMonth) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(inv);
  }
  return groups;
}

// Track which month/invoice are expanded in the Archived Invoices view
let expandedArchivedMonth = null;
let expandedArchivedInvoice = null;

function renderArchivedMonths() {
  const container = qs("archivedMonthsContainer");
  if (!container) return;

  const groups = groupArchivedInvoices();
  if (!groups.size) {
    container.innerHTML = `<p class="muted" style="text-align:center;padding:20px;">No archived months yet. Invoices from previous calendar months will appear here.</p>`;
    return;
  }

  const keys = [...groups.keys()].sort().reverse();
  container.innerHTML = keys.map(key => {
    const invs = groups.get(key);
    const total = invs.reduce((s, inv) => s + Number(inv.total || 0), 0);
    const isOpen = expandedArchivedMonth === key;
    const arrow = isOpen ? "▼" : "▶";

    let body = "";
    if (isOpen) {
      // Sort invoices newest first within the month
      const sorted = invs.slice().sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
      body = `
        <div class="archived-month-body">
          <div style="margin-bottom:10px;">
            <button type="button" data-export-month="${escapeHtml(key)}">Download .xlsx for ${escapeHtml(monthLabel(key))}</button>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Invoice #</th>
                  <th>Date</th>
                  <th>User</th>
                  <th>Location</th>
                  <th>Truck</th>
                  <th>Items</th>
                  <th>Total</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                ${sorted.map(inv => {
                  const lines = Array.isArray(inv.lineItems) ? inv.lineItems : [];
                  const isInvOpen = expandedArchivedInvoice === inv.invoiceNumber;
                  const rows = [`
                    <tr>
                      <td>
                        <strong>${escapeHtml(inv.invoiceNumber || "")}</strong>
                        ${inv.isDamageWriteOff ? `<br><span class="damage-badge">DAMAGE</span>` : ""}
                      </td>
                      <td>${escapeHtml(formatDate(inv.date))}</td>
                      <td>${escapeHtml(inv.user || "—")}</td>
                      <td>${escapeHtml(inv.location || "—")}</td>
                      <td>${escapeHtml(inv.truck || "—")}</td>
                      <td>${lines.length}</td>
                      <td><strong>${money(inv.total)}</strong></td>
                      <td>
                        <div class="action-buttons">
                          <button type="button" class="secondary" data-archived-action="toggle" data-invnum="${escapeHtml(inv.invoiceNumber)}">${isInvOpen ? "Hide" : "View"}</button>
                          <button type="button" data-archived-action="pdf" data-invnum="${escapeHtml(inv.invoiceNumber)}">PDF</button>
                        </div>
                      </td>
                    </tr>
                  `];
                  if (isInvOpen) {
                    rows.push(`
                      <tr>
                        <td colspan="8" style="background:#f8fafc;">
                          <table style="margin:8px 0;">
                            <thead>
                              <tr>
                                <th>Racking Type</th><th>Item / Part</th><th>Qty</th><th>Cost Each</th><th>Line Total</th>
                              </tr>
                            </thead>
                            <tbody>
                              ${lines.map(l => `
                                <tr>
                                  <td>${escapeHtml(l.rackingType || "")}</td>
                                  <td>${escapeHtml(l.partName || "")}</td>
                                  <td>${Number(l.quantityUsed || 0)}</td>
                                  <td>${money(l.costEach)}</td>
                                  <td>${money(l.total)}</td>
                                </tr>
                              `).join("")}
                            </tbody>
                          </table>
                          ${inv.notes ? `<p class="muted" style="margin:6px 0 8px;"><strong>Notes:</strong> ${escapeHtml(inv.notes)}</p>` : ""}
                        </td>
                      </tr>
                    `);
                  }
                  return rows.join("");
                }).join("")}
              </tbody>
            </table>
          </div>
        </div>
      `;
    }

    return `
      <div class="archived-month-card">
        <button type="button" class="archived-month-header" data-toggle-month="${escapeHtml(key)}">
          <span style="font-size:18px;margin-right:8px;">${arrow}</span>
          <strong style="font-size:16px;">${escapeHtml(monthLabel(key))}</strong>
          <span class="muted" style="margin-left:auto;">${invs.length} invoice${invs.length === 1 ? "" : "s"} · ${money(total)}</span>
        </button>
        ${body}
      </div>
    `;
  }).join("");

  // Wire up month-header toggles
  container.querySelectorAll("button[data-toggle-month]").forEach(btn => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.toggleMonth;
      expandedArchivedMonth = (expandedArchivedMonth === key) ? null : key;
      expandedArchivedInvoice = null; // close any open invoice when changing months
      renderArchivedMonths();
    });
  });

  // Wire up Download .xlsx buttons
  container.querySelectorAll("button[data-export-month]").forEach(btn => {
    btn.addEventListener("click", () => exportArchivedMonth(btn.dataset.exportMonth));
  });

  // Wire up View / PDF buttons per invoice
  container.querySelectorAll("button[data-archived-action]").forEach(btn => {
    const action = btn.dataset.archivedAction;
    const invnum = btn.dataset.invnum;
    btn.addEventListener("click", () => {
      if (action === "toggle") {
        expandedArchivedInvoice = (expandedArchivedInvoice === invnum) ? null : invnum;
        renderArchivedMonths();
      } else if (action === "pdf") {
        downloadArchivedInvoicePdf(invnum);
      }
    });
  });
}

function downloadArchivedInvoicePdf(invoiceNumber) {
  const invoice = adminState.invoices.find(inv => inv.invoiceNumber === invoiceNumber);
  if (!invoice) {
    showAdminMessage("Invoice not found.", true);
    return;
  }
  buildAndDownloadInvoicePdf(invoice);
}

// ---- Helper functions for PDF generation (copied from app.js) ----

function formatDate(stored) {
  if (!stored) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(stored));
  if (!m) return String(stored);
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.toLocaleDateString();
}

function getInvoiceLineItems(invoice) {
  if (Array.isArray(invoice.lineItems)) return invoice.lineItems;
  return [{
    rackingType: invoice.rackingType,
    partId: invoice.partId,
    partName: invoice.partName,
    quantityUsed: invoice.quantityUsed,
    costEach: invoice.costEach,
    total: invoice.total
  }];
}

// Builds a branded PDF for a given invoice. Mirrors the app.js version.
function buildAndDownloadInvoicePdf(invoice) {
  if (!window.jspdf || typeof window.jspdf.jsPDF !== "function") {
    showAdminMessage("PDF library didn't load. Check your internet connection and refresh the page.", true);
    return;
  }
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF();
  if (typeof doc.autoTable !== "function") {
    showAdminMessage("PDF table library didn't load. Check your internet connection and refresh the page.", true);
    return;
  }
  const lineItems = getInvoiceLineItems(invoice);

  const GREEN_DARK = [15, 58, 42];
  const GREEN_MID  = [22, 107, 70];
  const YELLOW     = [245, 209, 22];
  const PAGE_W     = doc.internal.pageSize.getWidth();

  // Header band
  doc.setFillColor(...GREEN_DARK);
  doc.rect(0, 0, PAGE_W, 32, "F");
  doc.setFillColor(...YELLOW);
  doc.rect(0, 32, PAGE_W, 2, "F");

  doc.setTextColor(...YELLOW);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(22);
  doc.text("Mc Racking", 14, 16);

  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  const hq = [
    "McCoy Corporation Headquarters",
    "1350 N I.H. 35",
    "San Marcos, TX 78666"
  ];
  let hqY = 12;
  for (const line of hq) {
    doc.text(line, PAGE_W - 14, hqY, { align: "right" });
    hqY += 5;
  }

  const isDamage = !!invoice.isDamageWriteOff;
  doc.setTextColor(...GREEN_DARK);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(15);
  doc.text(isDamage ? "DAMAGE WRITE-OFF INVOICE" : "RACKING INVENTORY INVOICE", 14, 46);

  if (isDamage) {
    doc.saveGraphicsState();
    doc.setGState(new doc.GState({ opacity: 0.18 }));
    doc.setTextColor(180, 30, 30);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(56);
    doc.text("DAMAGE WRITE-OFF", PAGE_W / 2, 150, { align: "center", angle: 25 });
    doc.restoreGraphicsState();
    doc.setTextColor(...GREEN_DARK);
  }

  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.setTextColor(80, 80, 80);
  doc.text("INVOICE #", 14, 56);
  doc.text("DATE", 14, 66);
  if (invoice.lastEditedDate && invoice.lastEditedDate !== invoice.date) {
    doc.text("LAST EDITED", 14, 76);
  }
  doc.setFont("helvetica", "normal");
  doc.setTextColor(0, 0, 0);
  doc.setFontSize(11);
  doc.text(invoice.invoiceNumber || "", 50, 56);
  doc.text(formatDate(invoice.date) || "", 50, 66);
  if (invoice.lastEditedDate && invoice.lastEditedDate !== invoice.date) {
    doc.text(formatDate(invoice.lastEditedDate) || "", 50, 76);
  }

  // Ship To box
  const shipBoxX = 115, shipBoxY = 50, shipBoxW = 81, shipBoxH = 38;
  doc.setDrawColor(...GREEN_MID);
  doc.setLineWidth(0.5);
  doc.rect(shipBoxX, shipBoxY, shipBoxW, shipBoxH, "S");
  doc.setFillColor(...GREEN_DARK);
  doc.rect(shipBoxX, shipBoxY, shipBoxW, 6, "F");
  doc.setTextColor(...YELLOW);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);
  doc.text("SHIP TO", shipBoxX + 3, shipBoxY + 4.4);
  doc.setTextColor(0, 0, 0);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  const loc = invoice.locationDetails || {};
  const locName = loc.name || invoice.location || "";
  let by = shipBoxY + 12;
  if (locName) { doc.text(locName, shipBoxX + 3, by); by += 5; }
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  if (loc.address) { doc.text(loc.address, shipBoxX + 3, by); by += 4.5; }
  const cityState = [loc.city, loc.state].filter(Boolean).join(", ");
  const cityStateZip = (cityState + (loc.zip ? " " + loc.zip : "")).trim();
  if (cityStateZip) { doc.text(cityStateZip, shipBoxX + 3, by); by += 4.5; }
  if (loc.phone) { doc.text("Phone: " + loc.phone, shipBoxX + 3, by); by += 4.5; }

  let belowY = Math.max(82, shipBoxY + shipBoxH + 6);
  if (invoice.user) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.setTextColor(80, 80, 80);
    doc.text("CREATED BY", 14, belowY);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(11);
    doc.setTextColor(0, 0, 0);
    doc.text(invoice.user, 50, belowY);
    belowY += 7;
  }
  if (invoice.truck) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.setTextColor(80, 80, 80);
    doc.text("TRUCK", 14, belowY);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(11);
    doc.setTextColor(0, 0, 0);
    doc.text(invoice.truck, 50, belowY);
    belowY += 7;
  }
  if (invoice.workOrderNumber) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.setTextColor(80, 80, 80);
    doc.text("WORK ORDER #", 14, belowY);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(11);
    doc.setTextColor(0, 0, 0);
    doc.text(invoice.workOrderNumber, 50, belowY);
    belowY += 7;
  }
  if (invoice.poNumber) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.setTextColor(80, 80, 80);
    doc.text("PO #", 14, belowY);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(11);
    doc.setTextColor(0, 0, 0);
    doc.text(invoice.poNumber, 50, belowY);
    belowY += 7;
  }

  doc.autoTable({
    startY: belowY + 4,
    head: [["Racking Type", "Item / Part", "Qty Used", "Cost Each", "Line Total"]],
    body: lineItems.map(line => [
      line.rackingType,
      line.partName,
      line.quantityUsed,
      money(line.costEach),
      money(line.total)
    ]),
    headStyles: { fillColor: GREEN_DARK, textColor: YELLOW, fontStyle: "bold" },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    styles: { fontSize: 10, cellPadding: 3 },
    columnStyles: { 2: { halign: "right" }, 3: { halign: "right" }, 4: { halign: "right" } },
    margin: { left: 14, right: 14 }
  });

  let finalY = doc.lastAutoTable.finalY + 6;
  doc.setFillColor(...GREEN_DARK);
  doc.rect(14, finalY, PAGE_W - 28, 12, "F");
  doc.setTextColor(...YELLOW);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(13);
  doc.text("INVOICE TOTAL", 18, finalY + 8);
  doc.text(money(invoice.total), PAGE_W - 18, finalY + 8, { align: "right" });

  finalY += 22;
  doc.setTextColor(0, 0, 0);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  if (invoice.notes) {
    doc.setFont("helvetica", "bold");
    doc.text("Notes:", 14, finalY);
    finalY += 6;
    doc.setFont("helvetica", "normal");
    const wrapped = doc.splitTextToSize(String(invoice.notes), PAGE_W - 28);
    doc.text(wrapped, 14, finalY);
    finalY += wrapped.length * 5 + 8;
  }
  doc.text("Authorized Signature: ______________________________", 14, finalY);

  doc.setTextColor(120, 120, 120);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.text("Mc Racking - McCoy Corporation Headquarters - 1350 N I.H. 35, San Marcos, TX 78666",
           PAGE_W / 2, doc.internal.pageSize.getHeight() - 8, { align: "center" });

  doc.save(`${invoice.invoiceNumber}.pdf`);
}

// Builds a "Racking Received" PDF for a given receipt (from the Receiving tab).
// Acts as the receiving record — replaces the need to upload the supplier's actual PDF.
function buildAndDownloadReceiptPdf(receipt) {
  if (!window.jspdf || typeof window.jspdf.jsPDF !== "function") {
    showAdminMessage("PDF library didn't load. Check your internet connection and refresh the page.", true);
    return;
  }
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF();
  if (typeof doc.autoTable !== "function") {
    showAdminMessage("PDF table library didn't load. Check your internet connection and refresh the page.", true);
    return;
  }
  const r = normalizeReceipt(receipt);
  const lineItems = Array.isArray(r.lineItems) ? r.lineItems : [];

  const GREEN_DARK = [15, 58, 42];
  const GREEN_MID  = [22, 107, 70];
  const YELLOW     = [245, 209, 22];
  const PAGE_W     = doc.internal.pageSize.getWidth();

  // ===== HEADER BAND =====
  doc.setFillColor(...GREEN_DARK);
  doc.rect(0, 0, PAGE_W, 32, "F");
  doc.setFillColor(...YELLOW);
  doc.rect(0, 32, PAGE_W, 2, "F");

  doc.setTextColor(...YELLOW);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(22);
  doc.text("Mc Racking", 14, 16);

  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  const hq = [
    "McCoy Corporation Headquarters",
    "1350 N I.H. 35",
    "San Marcos, TX 78666"
  ];
  let hqY = 12;
  for (const line of hq) {
    doc.text(line, PAGE_W - 14, hqY, { align: "right" });
    hqY += 5;
  }

  // ===== TITLE =====
  doc.setTextColor(...GREEN_DARK);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(15);
  doc.text("RACKING RECEIVED", 14, 46);

  // ===== LEFT METADATA =====
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.setTextColor(80, 80, 80);
  doc.text("DATE", 14, 56);
  if (r.recordedBy) doc.text("RECORDED BY", 14, 66);

  doc.setFont("helvetica", "normal");
  doc.setTextColor(0, 0, 0);
  doc.setFontSize(11);
  doc.text(formatDate(r.date) || "", 50, 56);
  if (r.recordedBy) doc.text(r.recordedBy, 50, 66);

  // ===== RECEIVED FROM BOX (right side) =====
  const boxX = 115, boxY = 50, boxW = 81, boxH = 38;
  doc.setDrawColor(...GREEN_MID);
  doc.setLineWidth(0.5);
  doc.rect(boxX, boxY, boxW, boxH, "S");
  doc.setFillColor(...GREEN_DARK);
  doc.rect(boxX, boxY, boxW, 6, "F");
  doc.setTextColor(...YELLOW);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);
  doc.text("RECEIVED FROM", boxX + 3, boxY + 4.4);

  doc.setTextColor(0, 0, 0);
  let by = boxY + 12;
  if (r.supplier) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.text(r.supplier, boxX + 3, by);
    by += 6;
  } else {
    doc.setFont("helvetica", "italic");
    doc.setFontSize(10);
    doc.setTextColor(150, 150, 150);
    doc.text("(no supplier on file)", boxX + 3, by);
    doc.setTextColor(0, 0, 0);
    by += 6;
  }
  if (r.po) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(80, 80, 80);
    doc.text("PO / INVOICE #", boxX + 3, by);
    by += 4.5;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.setTextColor(0, 0, 0);
    doc.text(r.po, boxX + 3, by);
    by += 5;
  }

  // ===== LINE ITEMS TABLE =====
  const tableStartY = Math.max(78, boxY + boxH + 6);
  doc.autoTable({
    startY: tableStartY,
    head: [["Racking Type", "Item / Part", "Qty Received", "Cost Each", "Line Total"]],
    body: lineItems.map(li => [
      li.rackingType || "",
      li.partName || "",
      Number(li.qtyReceived || 0),
      money(li.costEach),
      money(li.lineTotal || (Number(li.qtyReceived || 0) * Number(li.costEach || 0)))
    ]),
    headStyles: { fillColor: GREEN_DARK, textColor: YELLOW, fontStyle: "bold" },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    styles: { fontSize: 10, cellPadding: 3 },
    columnStyles: { 2: { halign: "right" }, 3: { halign: "right" }, 4: { halign: "right" } },
    margin: { left: 14, right: 14 }
  });

  // ===== TOTAL BAR =====
  let finalY = doc.lastAutoTable.finalY + 6;
  doc.setFillColor(...GREEN_DARK);
  doc.rect(14, finalY, PAGE_W - 28, 12, "F");
  doc.setTextColor(...YELLOW);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(13);
  doc.text("RECEIPT TOTAL", 18, finalY + 8);
  doc.text(money(r.totalValue || 0), PAGE_W - 18, finalY + 8, { align: "right" });

  finalY += 22;
  doc.setTextColor(0, 0, 0);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  if (r.notes) {
    doc.setFont("helvetica", "bold");
    doc.text("Notes:", 14, finalY);
    finalY += 6;
    doc.setFont("helvetica", "normal");
    const wrapped = doc.splitTextToSize(String(r.notes), PAGE_W - 28);
    doc.text(wrapped, 14, finalY);
    finalY += wrapped.length * 5 + 8;
  }
  doc.text("Received Signature: ______________________________", 14, finalY);

  // Footer
  doc.setTextColor(120, 120, 120);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.text("Mc Racking - McCoy Corporation Headquarters - 1350 N I.H. 35, San Marcos, TX 78666",
           PAGE_W / 2, doc.internal.pageSize.getHeight() - 8, { align: "center" });

  // Filename: Receipt-YYYY-MM-DD-Supplier-PO.pdf (sanitized)
  const safe = s => String(s || "").replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "");
  const parts = ["Receipt", r.date, safe(r.supplier), safe(r.po)].filter(Boolean);
  const filename = parts.join("-") + ".pdf";
  doc.save(filename);
}

function downloadReceiptPdf(receiptId) {
  const receipt = adminState.receipts.find(r => r.id === receiptId);
  if (!receipt) {
    showAdminMessage("Receipt not found.", true);
    return;
  }
  buildAndDownloadReceiptPdf(receipt);
}

function exportArchivedMonth(monthKey) {
  if (typeof XLSX === "undefined") {
    showAdminMessage("Excel library failed to load. Check your internet connection and try again.", true);
    return;
  }
  const groups = groupArchivedInvoices();
  const invs = groups.get(monthKey) || [];
  if (!invs.length) {
    showAdminMessage("No invoices for that month.", true);
    return;
  }

  const sorted = invs.slice().sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));

  const summaryRows = sorted.map(inv => {
    const lines = Array.isArray(inv.lineItems) ? inv.lineItems : [];
    return {
      "Invoice #": inv.invoiceNumber || "",
      "Date": inv.date || "",
      "Last Edited": inv.lastEditedDate || "",
      "User": inv.user || "",
      "Location": inv.location || "",
      "Truck": inv.truck || "",
      "Line Items": lines.length,
      "Total": Number(inv.total || 0)
    };
  });
  const summaryTotal = summaryRows.reduce((s, r) => s + r["Total"], 0);
  summaryRows.push({});
  summaryRows.push({ "Invoice #": "TOTAL", "Total": summaryTotal });
  const wsSummary = XLSX.utils.json_to_sheet(summaryRows);
  wsSummary["!cols"] = [
    { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 18 },
    { wch: 22 }, { wch: 14 }, { wch: 10 }, { wch: 12 }
  ];
  formatColumnAsCurrency(wsSummary, summaryRows.length, "H");

  const lineRows = [];
  for (const inv of sorted) {
    const lines = Array.isArray(inv.lineItems) ? inv.lineItems : [];
    for (const l of lines) {
      lineRows.push({
        "Invoice #": inv.invoiceNumber || "",
        "Date": inv.date || "",
        "User": inv.user || "",
        "Location": inv.location || "",
        "Truck": inv.truck || "",
        "Racking Type": l.rackingType || "",
        "Item / Part": l.partName || "",
        "Qty Used": Number(l.quantityUsed || 0),
        "Cost Each": Number(l.costEach || 0),
        "Line Total": Number(l.total || 0)
      });
    }
  }
  const lineTotal = lineRows.reduce((s, r) => s + r["Line Total"], 0);
  lineRows.push({});
  lineRows.push({ "Invoice #": "TOTAL", "Line Total": lineTotal });
  const wsLines = XLSX.utils.json_to_sheet(lineRows);
  wsLines["!cols"] = [
    { wch: 12 }, { wch: 12 }, { wch: 18 }, { wch: 22 }, { wch: 14 },
    { wch: 18 }, { wch: 50 }, { wch: 10 }, { wch: 11 }, { wch: 12 }
  ];
  formatColumnAsCurrency(wsLines, lineRows.length, "I");
  formatColumnAsCurrency(wsLines, lineRows.length, "J");

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, wsSummary, "Invoice Summary");
  XLSX.utils.book_append_sheet(wb, wsLines, "Line Items");

  const filename = `mc-racking-invoices-${monthKey}-${monthLabel(monthKey).replace(" ", "-")}.xlsx`;
  XLSX.writeFile(wb, filename);
  showAdminMessage(`Downloaded: ${filename} (${sorted.length} invoice${sorted.length === 1 ? "" : "s"}, ${lineRows.length - 2} line items)`, false);
}

// Apply currency number format to every data cell in the given column letter.
// Skips the header row (row 1) and the blank/total separator if any.
function formatColumnAsCurrency(ws, totalRowsIncludingHeader, colLetter) {
  // json_to_sheet adds a header row, so data starts at row 2
  for (let r = 2; r <= totalRowsIncludingHeader + 1; r++) {
    const addr = colLetter + r;
    const cell = ws[addr];
    if (cell && typeof cell.v === "number") {
      cell.z = '"$"#,##0.00';
    }
  }
}

// ---------- AUDIT tab ------------------------------------------------------

function renderAuditLog() {
  const body = qs("auditBody");
  if (!adminState.auditLog.length) {
    body.innerHTML = `<tr><td colspan="5" class="muted" style="text-align:center;padding:20px;">No admin changes yet.</td></tr>`;
    return;
  }
  body.innerHTML = adminState.auditLog.map(entry => {
    const d = entry.details || {};
    let detailText = "";
    if (entry.action === "EDIT_PART") {
      const beforeVal = d.field === "costEach" ? money(d.before) : escapeHtml(String(d.before));
      const afterVal  = d.field === "costEach" ? money(d.after)  : escapeHtml(String(d.after));
      detailText = `<code>${escapeHtml(d.field)}</code>: ${beforeVal} → ${afterVal}`;
    } else if (entry.action === "ADD_PART") {
      detailText = `Added new part (id ${escapeHtml(d.partId || "")})`;
    } else if (entry.action === "DELETE_PART") {
      detailText = `Deleted part (id ${escapeHtml(d.partId || "")})`;
    } else if (entry.action === "RESTORE_PART") {
      detailText = `Restored part (id ${escapeHtml(d.partId || "")})`;
    } else if (entry.action === "RESTORE_INVOICE") {
      detailText = `Restored invoice with ${Number(d.lineItemCount || 0)} line item(s)`;
    } else if (entry.action === "DELETE_INVOICE") {
      detailText = `Deleted invoice ${escapeHtml(d.invoiceNumber || "")} (${Number(d.lineItemCount || 0)} line item(s), ${money(d.total)})`;
    } else if (entry.action === "ADD_USER" || entry.action === "REMOVE_USER") {
      detailText = `User: ${escapeHtml(d.user || "")}`;
    } else if (entry.action === "ADD_LOCATION" || entry.action === "REMOVE_LOCATION") {
      detailText = `Location: ${escapeHtml(d.location || "")}`;
    } else if (entry.action === "ADD_TRUCK" || entry.action === "REMOVE_TRUCK") {
      detailText = `Truck: ${escapeHtml(d.truck || "")}`;
    } else {
      detailText = escapeHtml(JSON.stringify(d));
    }
    return `
      <tr>
        <td>${escapeHtml(formatWhen(entry.timestamp))}</td>
        <td>${escapeHtml(entry.admin || "")}</td>
        <td><strong>${escapeHtml(entry.action || "")}</strong></td>
        <td>${escapeHtml(entry.target || "")}</td>
        <td>${detailText}</td>
      </tr>
    `;
  }).join("");
}

// ---------- RECEIVING tab --------------------------------------------------

// Working state for the in-progress receipt (cleared after successful save)
let receiptLines = [];      // [{rackingType, partId, qty, cost}, ...]
let expandedReceipts = new Set(); // which receipt IDs are expanded in history

function newEmptyReceiptLine() {
  return { rackingType: "", partId: "", qty: "", cost: "" };
}

function ensureAtLeastOneReceiptLine() {
  if (receiptLines.length === 0) receiptLines.push(newEmptyReceiptLine());
}

function rackingTypeOptions(selected) {
  const types = [...new Set(adminState.parts.map(p => p.rackingType).filter(Boolean))].sort();
  return `<option value="">— Select —</option>` +
    types.map(t => `<option value="${escapeHtml(t)}"${t === selected ? " selected" : ""}>${escapeHtml(t)}</option>`).join("");
}

function partOptionsForType(rackingType, selected) {
  const parts = adminState.parts
    .filter(p => !rackingType || p.rackingType === rackingType)
    .slice()
    .sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  return `<option value="">— Select —</option>` +
    parts.map(p => `<option value="${escapeHtml(p.id)}"${p.id === selected ? " selected" : ""}>${escapeHtml(p.name)}</option>`).join("");
}

function renderReceiptLineItems() {
  const container = qs("receiptLineItems");
  if (!container) return;
  ensureAtLeastOneReceiptLine();

  container.innerHTML = receiptLines.map((line, i) => {
    const part = line.partId ? adminState.parts.find(p => p.id === line.partId) : null;
    const currentCost = part ? Number(part.costEach || 0) : null;
    const hint = currentCost !== null
      ? `Active cost: ${money(currentCost)}`
      : "";
    const canRemove = receiptLines.length > 1;
    return `
      <div class="receipt-line-row" data-line-index="${i}">
        <div class="receipt-line-grid">
          <label>
            <span>Racking Type</span>
            <select class="receipt-line-type">${rackingTypeOptions(line.rackingType)}</select>
          </label>
          <label class="wide-part">
            <span>Item / Part</span>
            <select class="receipt-line-part">${partOptionsForType(line.rackingType, line.partId)}</select>
          </label>
          <label>
            <span>Qty</span>
            <input class="receipt-line-qty" type="number" min="1" step="1" value="${escapeHtml(String(line.qty))}" placeholder="0">
          </label>
          <label>
            <span>Cost Each ($)</span>
            <input class="receipt-line-cost" type="number" min="0" step="0.01" value="${escapeHtml(String(line.cost))}" placeholder="0.00">
            <span class="receipt-line-hint muted" style="font-size:11px;font-weight:normal;">${hint}</span>
          </label>
          <button type="button" class="receipt-line-remove danger" ${canRemove ? "" : "disabled style='visibility:hidden;'"} title="Remove this line">×</button>
        </div>
      </div>
    `;
  }).join("");

  // Wire up listeners for each row
  container.querySelectorAll(".receipt-line-row").forEach(row => {
    const i = Number(row.dataset.lineIndex);
    const typeSel = row.querySelector(".receipt-line-type");
    const partSel = row.querySelector(".receipt-line-part");
    const qtyInp = row.querySelector(".receipt-line-qty");
    const costInp = row.querySelector(".receipt-line-cost");
    const removeBtn = row.querySelector(".receipt-line-remove");

    typeSel.addEventListener("change", () => {
      receiptLines[i].rackingType = typeSel.value;
      receiptLines[i].partId = ""; // reset part since racking changed
      renderReceiptLineItems();
      updateReceiptOrderTotal();
    });
    partSel.addEventListener("change", () => {
      receiptLines[i].partId = partSel.value;
      const part = adminState.parts.find(p => p.id === partSel.value);
      // Pre-fill cost field if it's empty, using the part's current cost
      if (part && (receiptLines[i].cost === "" || receiptLines[i].cost === undefined)) {
        receiptLines[i].cost = Number(part.costEach || 0).toFixed(2);
      }
      renderReceiptLineItems();
      updateReceiptOrderTotal();
    });
    qtyInp.addEventListener("input", () => {
      receiptLines[i].qty = qtyInp.value;
      updateReceiptOrderTotal();
    });
    costInp.addEventListener("input", () => {
      receiptLines[i].cost = costInp.value;
      updateReceiptOrderTotal();
    });
    removeBtn.addEventListener("click", () => {
      receiptLines.splice(i, 1);
      renderReceiptLineItems();
      updateReceiptOrderTotal();
    });
  });

  updateReceiptOrderTotal();
}

function updateReceiptOrderTotal() {
  const el = qs("receiptOrderTotal");
  if (!el) return;
  let totalQty = 0, totalValue = 0, validLines = 0;
  for (const line of receiptLines) {
    const qty = Math.floor(Number(line.qty || 0));
    const cost = Number(line.cost || 0);
    if (qty > 0 && cost > 0) {
      totalQty += qty;
      totalValue += qty * cost;
      validLines++;
    }
  }
  if (validLines === 0) {
    el.textContent = "";
  } else {
    el.innerHTML = `<strong>${validLines}</strong> line${validLines === 1 ? "" : "s"} · <strong>${totalQty}</strong> total qty · <strong>${money(totalValue)}</strong> order value`;
  }
}

function addReceiptLineItem() {
  receiptLines.push(newEmptyReceiptLine());
  renderReceiptLineItems();
}

function resetReceiptForm() {
  receiptLines = [newEmptyReceiptLine()];
  const form = qs("receivingForm");
  if (form) form.reset();
  const dateInput = qs("receiptDate");
  if (dateInput) dateInput.value = new Date().toISOString().slice(0, 10);
  renderReceiptLineItems();
}

async function handleReceiptSubmit(e) {
  e.preventDefault();
  if (!requireAdminUser()) return;

  const date = qs("receiptDate").value;
  const supplier = qs("receiptSupplier").value.trim();
  const po = qs("receiptPO").value.trim();
  const notes = qs("receiptNotes").value.trim();

  if (!date) return showAdminMessage("Please enter the receipt date.", true);

  // Validate and prepare line items
  const prepared = [];
  const seenPartIds = new Set();
  for (let i = 0; i < receiptLines.length; i++) {
    const line = receiptLines[i];
    const partId = line.partId;
    const qty = Math.floor(Number(line.qty || 0));
    const cost = Number(line.cost || 0);
    const skipIfEmpty = !partId && !line.qty && !line.cost;
    if (skipIfEmpty) continue; // ignore completely empty rows
    if (!partId) return showAdminMessage(`Line ${i + 1}: please select a part.`, true);
    if (qty <= 0) return showAdminMessage(`Line ${i + 1}: quantity must be greater than zero.`, true);
    if (cost <= 0) return showAdminMessage(`Line ${i + 1}: cost per unit must be greater than zero.`, true);
    if (seenPartIds.has(partId)) {
      const part = adminState.parts.find(p => p.id === partId);
      return showAdminMessage(`Line ${i + 1}: "${part ? part.name : partId}" appears more than once. Combine quantities into a single line.`, true);
    }
    seenPartIds.add(partId);
    const part = adminState.parts.find(p => p.id === partId);
    if (!part) return showAdminMessage(`Line ${i + 1}: part not found in inventory.`, true);
    prepared.push({ partId, part, qty, cost });
  }
  if (!prepared.length) return showAdminMessage("Add at least one line item with a part, quantity, and cost.", true);

  // Build confirmation summary
  let totalQty = 0, totalValue = 0;
  const lineSummaries = prepared.map(({ part, qty, cost }) => {
    const prevCost = Number(part.costEach || 0);
    const changed = Math.abs(cost - prevCost) > 0.001;
    totalQty += qty;
    totalValue += qty * cost;
    return `• ${part.name} — ${qty} @ ${money(cost)}${changed ? ` (was ${money(prevCost)})` : ""}`;
  });

  const summary = `Record receipt:\n\n${supplier ? `Supplier: ${supplier}\n` : ""}${po ? `PO #: ${po}\n` : ""}Date: ${date}\n\nLine items (${prepared.length}):\n${lineSummaries.join("\n")}\n\nTotal: ${totalQty} units, ${money(totalValue)}\n\nProceed?`;
  if (!confirm(summary)) return;

  const btn = qs("receiptSubmit");
  const user = getAdminUser();
  btn.disabled = true;
  btn.textContent = "Saving...";

  try {
    const receiptRef = db.collection("receipts").doc();
    const receiptId = receiptRef.id;

    // Atomic write: bump every part's qty/cost + save receipt + log movements + audit
    await db.runTransaction(async tx => {
      // === reads first ===
      const partRefs = prepared.map(p => db.collection("parts").doc(p.partId));
      const partDocs = await Promise.all(partRefs.map(ref => tx.get(ref)));
      for (let i = 0; i < partDocs.length; i++) {
        if (!partDocs[i].exists) throw new Error(`Part ${prepared[i].part.name} no longer exists.`);
      }

      const now = firebase.firestore.FieldValue.serverTimestamp();
      const lineItemsForDoc = [];
      let docTotalValue = 0;
      let docTotalQty = 0;

      // === writes ===
      for (let i = 0; i < prepared.length; i++) {
        const { partId, qty, cost } = prepared[i];
        const partData = partDocs[i].data();
        const beforeQty = Number(partData.currentQuantity || 0);
        const beforeCost = Number(partData.costEach || 0);
        const costChanged = Math.abs(cost - beforeCost) > 0.001;

        // Update the part: bump qty, set new cost
        tx.update(partRefs[i], {
          currentQuantity: beforeQty + qty,
          costEach: cost,
          updatedAt: now
        });

        // Movement record (one per line item)
        tx.set(db.collection("inventory_movements").doc(), {
          timestamp: now,
          type: "RECEIPT",
          partId,
          partName: partData.name || "",
          rackingType: partData.rackingType || "",
          quantityChange: qty,
          beforeQuantity: beforeQty,
          afterQuantity: beforeQty + qty,
          user,
          details: { receiptId, supplier, po, costEach: cost, previousCost: beforeCost }
        });

        lineItemsForDoc.push({
          partId,
          partName: partData.name || "",
          rackingType: partData.rackingType || "",
          qtyReceived: qty,
          costEach: cost,
          previousCost: beforeCost,
          costChanged,
          previousQuantity: beforeQty,
          newQuantity: beforeQty + qty,
          lineTotal: qty * cost
        });
        docTotalValue += qty * cost;
        docTotalQty += qty;
      }

      // Save the single receipt doc holding all line items
      tx.set(receiptRef, {
        receiptId,
        date,
        supplier,
        po,
        notes,
        lineItems: lineItemsForDoc,
        totalQty: docTotalQty,
        totalValue: docTotalValue,
        recordedBy: user,
        createdAt: now
      });

      // Audit log (one entry per receipt, not per line)
      tx.set(db.collection("audit_log").doc(), {
        timestamp: now,
        admin: user,
        action: "RECEIVE_INVENTORY",
        target: po ? `${supplier || "(no supplier)"} / ${po}` : (supplier || "Receipt"),
        details: {
          receiptId, date, supplier, po,
          lineCount: prepared.length,
          totalQty: docTotalQty,
          totalValue: docTotalValue,
          lineItems: lineItemsForDoc.map(li => ({
            partId: li.partId,
            partName: li.partName,
            qty: li.qtyReceived,
            cost: li.costEach,
            previousCost: li.previousCost,
            costChanged: li.costChanged
          }))
        }
      });
    });

    showAdminMessage(`Receipt saved: ${prepared.length} line${prepared.length === 1 ? "" : "s"}, ${totalQty} units, ${money(totalValue)}.`, false);
    resetReceiptForm();
  } catch (err) {
    console.error("Receipt save failed:", err);
    showAdminMessage("Save failed: " + err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "Record Receipt";
  }
}

// Normalize a receipt doc to always have a `lineItems` array
// (backward compat with the old one-line-per-doc format).
function normalizeReceipt(r) {
  if (Array.isArray(r.lineItems) && r.lineItems.length) return r;
  return Object.assign({}, r, {
    lineItems: [{
      partId: r.partId || "",
      partName: r.partName || "",
      rackingType: r.rackingType || "",
      qtyReceived: Number(r.qtyReceived || 0),
      costEach: Number(r.costEach || 0),
      previousCost: Number(r.previousCost || 0),
      costChanged: !!r.costChanged,
      previousQuantity: Number(r.previousQuantity || 0),
      newQuantity: Number(r.newQuantity || 0),
      lineTotal: Number(r.qtyReceived || 0) * Number(r.costEach || 0)
    }],
    totalQty: Number(r.qtyReceived || 0),
    totalValue: Number(r.qtyReceived || 0) * Number(r.costEach || 0)
  });
}

function renderReceiptsTable() {
  const container = qs("receiptsContainer");
  if (!container) return;
  if (!adminState.receipts.length) {
    container.innerHTML = `<p class="muted" style="text-align:center;padding:20px;">No receipts recorded yet. Use the form above to log incoming racking.</p>`;
    return;
  }

  const sorted = adminState.receipts
    .map(normalizeReceipt)
    .slice()
    .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));

  container.innerHTML = sorted.map(r => {
    const isOpen = expandedReceipts.has(r.id);
    const arrow = isOpen ? "▼" : "▶";
    const labelPieces = [];
    if (r.date) labelPieces.push(escapeHtml(r.date));
    if (r.supplier) labelPieces.push(escapeHtml(r.supplier));
    if (r.po) labelPieces.push(escapeHtml(r.po));
    const headerLabel = labelPieces.length ? labelPieces.join(" — ") : "Receipt";
    const lineCount = r.lineItems.length;

    let body = "";
    if (isOpen) {
      body = `
        <div class="receipt-card-body">
          ${r.notes ? `<p style="margin:0 0 10px;"><strong>Notes:</strong> ${escapeHtml(r.notes)}</p>` : ""}
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Racking Type</th>
                  <th>Item / Part</th>
                  <th>Qty</th>
                  <th>Cost Each</th>
                  <th>Line Total</th>
                </tr>
              </thead>
              <tbody>
                ${r.lineItems.map(li => `
                  <tr>
                    <td>${escapeHtml(li.rackingType || "")}</td>
                    <td>${escapeHtml(li.partName || "")}</td>
                    <td>${Number(li.qtyReceived || 0)}</td>
                    <td>
                      ${money(li.costEach)}
                      ${li.costChanged ? `<br><span class="muted" style="font-size:11px;">was ${money(li.previousCost)}</span>` : ""}
                    </td>
                    <td>${money(li.lineTotal || (Number(li.qtyReceived || 0) * Number(li.costEach || 0)))}</td>
                  </tr>
                `).join("")}
              </tbody>
            </table>
          </div>
          <p class="muted" style="margin: 8px 0 0; font-size: 12px;">Recorded by ${escapeHtml(r.recordedBy || "—")}</p>
        </div>
      `;
    }

    return `
      <div class="receipt-card">
        <div class="receipt-card-header-row">
          <button type="button" class="receipt-card-header" data-toggle-receipt="${escapeHtml(r.id)}">
            <span style="font-size:18px;margin-right:8px;">${arrow}</span>
            <strong style="font-size:15px;">${headerLabel}</strong>
            <span class="muted" style="margin-left:auto;">${lineCount} item${lineCount === 1 ? "" : "s"} · ${r.totalQty} qty · ${money(r.totalValue)}</span>
          </button>
          <button type="button" class="receipt-card-pdf" data-receipt-pdf="${escapeHtml(r.id)}" title="Download a formatted receipt PDF generated from this record">PDF</button>
          ${r.poSource && r.poSource.fileBase64 ? `<button type="button" class="receipt-card-pdf" data-original-po="${escapeHtml(r.id)}" title="Download the original vendor PO/quote file that was imported" style="background:#166b46;">Original PO</button>` : ""}
        </div>
        ${body}
      </div>
    `;
  }).join("");

  container.querySelectorAll("button[data-toggle-receipt]").forEach(btn => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.toggleReceipt;
      if (expandedReceipts.has(id)) expandedReceipts.delete(id);
      else expandedReceipts.add(id);
      renderReceiptsTable();
    });
  });

  container.querySelectorAll("button[data-receipt-pdf]").forEach(btn => {
    btn.addEventListener("click", () => downloadReceiptPdf(btn.dataset.receiptPdf));
  });

  container.querySelectorAll("button[data-original-po]").forEach(btn => {
    btn.addEventListener("click", () => downloadOriginalPOForReceipt(btn.dataset.originalPo));
  });
}

// Download the original vendor PO file that was attached when this receipt
// was created via the "Import from PO" flow.
function downloadOriginalPOForReceipt(receiptId) {
  const receipt = adminState.receipts.find(r => r.id === receiptId);
  if (!receipt) {
    showAdminMessage("Receipt not found.", true);
    return;
  }
  if (!receipt.poSource || !receipt.poSource.fileBase64) {
    showAdminMessage("No original PO file attached to this receipt.", true);
    return;
  }
  try {
    const dataUrl = receipt.poSource.fileBase64;
    const commaIdx = dataUrl.indexOf(",");
    const header = commaIdx >= 0 ? dataUrl.substring(0, commaIdx) : "";
    const b64 = commaIdx >= 0 ? dataUrl.substring(commaIdx + 1) : dataUrl;
    const mimeMatch = header.match(/data:([^;]+);/);
    const mime = (mimeMatch && mimeMatch[1]) || receipt.poSource.fileType || "application/octet-stream";

    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const blob = new Blob([bytes], { type: mime });

    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = receipt.poSource.filename || `vendor-po-${receipt.po || receipt.id}.pdf`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showAdminMessage(`Downloaded: ${a.download}`, false);
  } catch (err) {
    console.error("Download original PO failed:", err);
    showAdminMessage("Couldn't open the attached file: " + err.message, true);
  }
}

// When parts change, re-render the line item rows so dropdowns are fresh
function populateReceivingDropdowns() {
  renderReceiptLineItems();
}

// ---------- INVOICE SEARCH tab ---------------------------------------------

let searchResults = []; // most recent flattened results (one row per line item)

function populateSearchFilters() {
  // Racking Types
  const types = [...new Set(adminState.parts.map(p => p.rackingType).filter(Boolean))].sort();
  const rt = qs("searchRackingType");
  if (rt) {
    const prev = rt.value;
    rt.innerHTML = `<option value="">All racking types</option>` +
      types.map(t => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join("");
    rt.value = prev;
  }

  // Parts (filtered by racking type if selected)
  populateSearchPartDropdown();

  // Stores
  const st = qs("searchStore");
  if (st) {
    const prev = st.value;
    st.innerHTML = `<option value="">All stores</option>` +
      adminState.locations.map(l => `<option value="${escapeHtml(l.name)}">${escapeHtml(l.name)}</option>`).join("");
    st.value = prev;
  }

  // Trucks
  const tr = qs("searchTruck");
  if (tr) {
    const prev = tr.value;
    tr.innerHTML = `<option value="">All trucks</option>` +
      adminState.trucks.map(t => `<option value="${escapeHtml(t.name)}">${escapeHtml(t.name)}</option>`).join("");
    tr.value = prev;
  }

  // Users (unique names seen on invoices)
  const users = [...new Set(adminState.invoices.map(inv => inv.user).filter(Boolean))].sort();
  const u = qs("searchUser");
  if (u) {
    const prev = u.value;
    u.innerHTML = `<option value="">All users</option>` +
      users.map(n => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join("");
    u.value = prev;
  }
}

function populateSearchPartDropdown() {
  const rt = qs("searchRackingType");
  const partSel = qs("searchPart");
  if (!partSel) return;
  const type = rt ? rt.value : "";
  const prev = partSel.value;
  const parts = adminState.parts
    .filter(p => !type || p.rackingType === type)
    .slice()
    .sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  partSel.innerHTML = `<option value="">All parts</option>` +
    parts.map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`).join("");
  partSel.value = prev;
}

function invoiceDateIso(inv) {
  const d = inv && inv.date ? String(inv.date) : "";
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (iso) return d;
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(d);
  if (us) return `${us[3]}-${String(us[1]).padStart(2, "0")}-${String(us[2]).padStart(2, "0")}`;
  return "";
}

function runInvoiceSearch() {
  const filters = {
    rackingType: qs("searchRackingType").value,
    partId: qs("searchPart").value,
    store: qs("searchStore").value,
    truck: qs("searchTruck").value,
    wo: qs("searchWO").value.trim().toLowerCase(),
    po: qs("searchPO").value.trim().toLowerCase(),
    user: qs("searchUser").value,
    from: qs("searchFrom").value,
    to: qs("searchTo").value
  };

  const rows = [];
  for (const inv of adminState.invoices) {
    // Invoice-level filters
    if (filters.store && inv.location !== filters.store) continue;
    if (filters.truck && inv.truck !== filters.truck) continue;
    if (filters.user && inv.user !== filters.user) continue;
    if (filters.wo && !(inv.workOrderNumber || "").toLowerCase().includes(filters.wo)) continue;
    if (filters.po && !(inv.poNumber || "").toLowerCase().includes(filters.po)) continue;
    const iso = invoiceDateIso(inv);
    if (filters.from && iso && iso < filters.from) continue;
    if (filters.to && iso && iso > filters.to) continue;

    const lines = Array.isArray(inv.lineItems) ? inv.lineItems : [];
    for (const li of lines) {
      if (filters.rackingType && li.rackingType !== filters.rackingType) continue;
      if (filters.partId && li.partId !== filters.partId) continue;
      rows.push({
        invoiceNumber: inv.invoiceNumber || "",
        date: iso || inv.date || "",
        location: inv.location || "",
        truck: inv.truck || "",
        rackingType: li.rackingType || "",
        partName: li.partName || "",
        qty: Number(li.quantityUsed || 0),
        wo: inv.workOrderNumber || "",
        po: inv.poNumber || "",
        user: inv.user || "",
        isVoid: !!inv.isVoid,
        isDamage: !!inv.isDamageWriteOff,
        lineTotal: Number(li.total || 0),
        _invoice: inv
      });
    }
  }

  // Sort newest first
  rows.sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.invoiceNumber).localeCompare(String(a.invoiceNumber)));

  searchResults = rows;
  renderSearchResults();
}

function renderSearchResults() {
  const body = qs("searchResultsBody");
  if (!body) return;

  // Totals
  const uniqueInvoices = new Set();
  let pieces = 0, value = 0;
  for (const r of searchResults) {
    if (r.isVoid) continue;
    uniqueInvoices.add(r.invoiceNumber);
    pieces += r.qty;
    value += r.lineTotal;
  }
  qs("searchTotalInvoices").textContent = uniqueInvoices.size;
  qs("searchTotalPieces").textContent = pieces;
  qs("searchTotalValue").textContent = money(value);
  qs("searchTotalRows").textContent = searchResults.length;

  if (!searchResults.length) {
    body.innerHTML = `<tr><td colspan="12" class="muted" style="text-align:center;padding:20px;">No results. Set filters above and click Search.</td></tr>`;
    return;
  }

  body.innerHTML = searchResults.map((r, i) => `
    <tr>
      <td>${escapeHtml(r.date)}</td>
      <td><strong>${escapeHtml(r.invoiceNumber)}</strong>${r.isDamage ? `<br><span class="damage-badge">DAMAGE</span>` : ""}</td>
      <td>${escapeHtml(r.location || "—")}</td>
      <td>${escapeHtml(r.truck || "—")}</td>
      <td>${escapeHtml(r.rackingType || "")}</td>
      <td>${escapeHtml(r.partName || "")}</td>
      <td>${r.qty}</td>
      <td>${escapeHtml(r.wo || "—")}</td>
      <td>${escapeHtml(r.po || "—")}</td>
      <td>${escapeHtml(r.user || "—")}</td>
      <td><span class="${r.isVoid ? "status-void" : "status-active"}">${r.isVoid ? "VOID" : "ACTIVE"}</span></td>
      <td>${r.isVoid ? "" : `<button type="button" class="danger" data-search-void="${escapeHtml(r.invoiceNumber)}">Void</button>`}</td>
    </tr>
  `).join("");

  body.querySelectorAll("button[data-search-void]").forEach(btn => {
    btn.addEventListener("click", () => voidInvoiceFromSearch(btn.dataset.searchVoid));
  });
}

async function voidInvoiceFromSearch(invNum) {
  if (!requireAdminUser()) return;
  if (!confirm(`Void invoice ${invNum}?\n\nThis marks the invoice as void (keeps the record but excludes it from totals). It does NOT return inventory. Use Recovery if you need to undo and restore stock.`)) return;
  const user = getAdminUser();
  try {
    await db.collection("invoices").doc(invNum).update({
      isVoid: true,
      voidedBy: user,
      voidedAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    await recordAudit("VOID_INVOICE", invNum, { invoiceNumber: invNum });
    showAdminMessage(`Voided ${invNum}.`, false);
    runInvoiceSearch(); // refresh results
  } catch (err) {
    console.error("Void failed:", err);
    showAdminMessage("Void failed: " + err.message, true);
  }
}

function clearInvoiceSearch() {
  ["searchRackingType", "searchPart", "searchStore", "searchTruck", "searchUser"].forEach(id => {
    const el = qs(id);
    if (el) el.value = "";
  });
  ["searchWO", "searchPO", "searchFrom", "searchTo"].forEach(id => {
    const el = qs(id);
    if (el) el.value = "";
  });
  populateSearchPartDropdown();
  searchResults = [];
  renderSearchResults();
}

function exportSearchToExcel() {
  if (typeof XLSX === "undefined") {
    showAdminMessage("Excel library didn't load. Check your connection and try again.", true);
    return;
  }
  if (!searchResults.length) {
    showAdminMessage("No results to export. Run a search first.", true);
    return;
  }
  const rows = searchResults.map(r => ({
    "Date": r.date,
    "Invoice #": r.invoiceNumber,
    "Store": r.location,
    "Truck": r.truck,
    "Racking Type": r.rackingType,
    "Item / Part": r.partName,
    "Qty": r.qty,
    "Work Order": r.wo,
    "PO #": r.po,
    "User": r.user,
    "Status": r.isVoid ? "VOID" : "ACTIVE",
    "Line Total": r.lineTotal
  }));
  // Totals row
  const activeRows = searchResults.filter(r => !r.isVoid);
  rows.push({});
  rows.push({
    "Date": "TOTAL (active rows)",
    "Qty": activeRows.reduce((s, r) => s + r.qty, 0),
    "Line Total": activeRows.reduce((s, r) => s + r.lineTotal, 0)
  });
  const ws = XLSX.utils.json_to_sheet(rows);
  ws["!cols"] = [
    { wch: 12 }, { wch: 12 }, { wch: 22 }, { wch: 14 },
    { wch: 18 }, { wch: 50 }, { wch: 8 }, { wch: 14 },
    { wch: 14 }, { wch: 18 }, { wch: 10 }, { wch: 12 }
  ];
  if (typeof formatColumnAsCurrency === "function") {
    formatColumnAsCurrency(ws, rows.length, "L");
  }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Invoice Search");
  const filename = `mc-racking-invoice-search-${new Date().toISOString().slice(0, 10)}.xlsx`;
  XLSX.writeFile(wb, filename);
  showAdminMessage(`Downloaded: ${filename}`, false);
}

function exportSearchToPdf() {
  if (!window.jspdf || typeof window.jspdf.jsPDF !== "function") {
    showAdminMessage("PDF library didn't load. Check your connection and try again.", true);
    return;
  }
  if (!searchResults.length) {
    showAdminMessage("No results to export. Run a search first.", true);
    return;
  }
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: "landscape" });
  if (typeof doc.autoTable !== "function") {
    showAdminMessage("PDF table library didn't load.", true);
    return;
  }
  const GREEN_DARK = [15, 58, 42];
  const YELLOW = [245, 209, 22];
  const PAGE_W = doc.internal.pageSize.getWidth();

  // Header band
  doc.setFillColor(...GREEN_DARK);
  doc.rect(0, 0, PAGE_W, 24, "F");
  doc.setFillColor(...YELLOW);
  doc.rect(0, 24, PAGE_W, 2, "F");
  doc.setTextColor(...YELLOW);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.text("Mc Racking — Invoice Search Report", 14, 15);
  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.text(new Date().toLocaleString(), PAGE_W - 14, 15, { align: "right" });

  // Summary totals
  const uniqueInvoices = new Set();
  let pieces = 0, value = 0;
  for (const r of searchResults) {
    if (r.isVoid) continue;
    uniqueInvoices.add(r.invoiceNumber);
    pieces += r.qty;
    value += r.lineTotal;
  }
  doc.setTextColor(...GREEN_DARK);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  const summary = `Invoices: ${uniqueInvoices.size}    Pieces: ${pieces}    Value: ${money(value)}    Rows: ${searchResults.length}`;
  doc.text(summary, 14, 34);

  doc.autoTable({
    startY: 40,
    head: [["Date", "Invoice", "Store", "Truck", "Racking Type", "Part", "Qty", "WO", "PO", "User", "Status"]],
    body: searchResults.map(r => [
      r.date, r.invoiceNumber, r.location, r.truck, r.rackingType,
      r.partName, r.qty, r.wo, r.po, r.user, r.isVoid ? "VOID" : "ACTIVE"
    ]),
    headStyles: { fillColor: GREEN_DARK, textColor: YELLOW, fontStyle: "bold" },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    styles: { fontSize: 8, cellPadding: 2 },
    margin: { left: 10, right: 10 }
  });

  doc.setTextColor(120, 120, 120);
  doc.setFontSize(7);
  doc.text("Mc Racking — McCoy Corporation Headquarters — 1350 N I.H. 35, San Marcos, TX 78666",
    PAGE_W / 2, doc.internal.pageSize.getHeight() - 6, { align: "center" });

  doc.save(`mc-racking-invoice-search-${new Date().toISOString().slice(0, 10)}.pdf`);
}

// ---------- Tab switching --------------------------------------------------

function setupTabs() {
  document.querySelectorAll(".tab-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach(p => p.classList.remove("active"));
      btn.classList.add("active");
      const id = "tab-" + btn.dataset.tab;
      qs(id).classList.add("active");
    });
  });
}

// ---------- Boot -----------------------------------------------------------

async function startAdmin() {
  setConnectionStatus("Connecting...", "");

  try {
    await ensureUserApproved({ adminOnly: true });
  } catch (err) {
    // ensureUserApproved already redirected or showed an overlay
    return;
  }

  // Show "Signed in as <name>" on the admin page header
  const signedInAs = qs("signedInAs");
  if (signedInAs && currentUserProfile) {
    signedInAs.innerHTML = `<span class="muted">Signed in as</span> <strong>${escapeHtml(currentUserProfile.displayName)}</strong>`;
    signedInAs.style.display = "";
  }

  const signOutBtn = qs("signOutBtn");
  if (signOutBtn) signOutBtn.addEventListener("click", signOutAndGoToLogin);

  setupTabs();

  qs("addPartForm").addEventListener("submit", addNewPart);
  qs("addUserForm").addEventListener("submit", addUser);
  qs("addLocationForm").addEventListener("submit", addLocation);
  const addTruckForm = qs("addTruckForm");
  if (addTruckForm) addTruckForm.addEventListener("submit", addTruck);

  qs("exportInventoryBtn").addEventListener("click", exportInventoryToExcel);
  qs("exportInvoicesBtn").addEventListener("click", exportInvoicesToExcel);

  const importBtn = qs("importLocationsBtn");
  if (importBtn) importBtn.addEventListener("click", importDefaultLocations);

  // Receiving form (multi-line)
  const receivingForm = qs("receivingForm");
  if (receivingForm) {
    receivingForm.addEventListener("submit", handleReceiptSubmit);
    // Default the date to today
    const dateInput = qs("receiptDate");
    if (dateInput) dateInput.value = new Date().toISOString().slice(0, 10);
    // Initial blank line
    receiptLines = [newEmptyReceiptLine()];
    renderReceiptLineItems();
    // "+ Add Line Item" button
    const addBtn = qs("addReceiptLineBtn");
    if (addBtn) addBtn.addEventListener("click", addReceiptLineItem);
  }

  // Invoice Search wiring
  const searchRunBtn = qs("searchRunBtn");
  if (searchRunBtn) searchRunBtn.addEventListener("click", runInvoiceSearch);
  const searchClearBtn = qs("searchClearBtn");
  if (searchClearBtn) searchClearBtn.addEventListener("click", clearInvoiceSearch);
  const searchXlsx = qs("searchExportXlsx");
  if (searchXlsx) searchXlsx.addEventListener("click", exportSearchToExcel);
  const searchPdf = qs("searchExportPdf");
  if (searchPdf) searchPdf.addEventListener("click", exportSearchToPdf);
  const searchRt = qs("searchRackingType");
  if (searchRt) searchRt.addEventListener("change", populateSearchPartDropdown);

  // Damage Estimate / Quote History moved to the Risk & Safety page (safety.html)

  attachAdminListeners();
}

// ===========================================================================
// PO IMPORT — upload a supplier PO/quote, parse, stage, save as receipt
// ===========================================================================

// Configure pdf.js worker on load
if (typeof pdfjsLib !== "undefined") {
  pdfjsLib.GlobalWorkerOptions.workerSrc =
    "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
}

// Current in-progress import (null when nothing is loaded)
// Shape: { fileName, fileType, fileBase64, metadata: {supplier, poNumber, date, total}, lines: [{include, qty, description, color, store, unitCost, totalCost, matchAction: 'match'|'create'|'skip', matchedPartId, newPartRackingType, newPartName}] }
let currentPOImport = null;

function setPOStatus(msg, kind) {
  const el = qs("poImportStatus");
  if (!el) return;
  el.textContent = msg || "";
  el.className = kind === "error" ? "error" : kind === "success" ? "success" : "muted";
}

// --- File handling ---------------------------------------------------------

async function handlePOImportFile(file) {
  if (!file) return;
  if (!requireAdminUser()) return;
  resetPOImport(false);

  const ext = (file.name.split(".").pop() || "").toLowerCase();
  setPOStatus(`Reading ${file.name}…`);

  try {
    if (file.size > 600 * 1024) {
      throw new Error(`File is ${(file.size / 1024).toFixed(0)} KB — the attached original file must be under 600 KB so the receipt record stays under Firestore's 1 MB document limit. If the supplier sent a bigger PDF, try saving it as "optimized" from your PDF viewer first.`);
    }
    const base64 = await fileToBase64(file);

    let parsed;
    if (ext === "pdf") {
      parsed = await parsePOFromPDF(file);
    } else if (ext === "xlsx" || ext === "xls") {
      parsed = await parsePOFromExcel(file);
    } else if (ext === "csv") {
      parsed = await parsePOFromCSV(file);
    } else {
      throw new Error(`Unsupported file type .${ext}. Use PDF, XLSX, or CSV.`);
    }

    if (!parsed.lines || parsed.lines.length === 0) {
      throw new Error("No line items found. The parser couldn't match any recognizable PO lines in this file. You can still use the manual Record New Racking Received form below.");
    }

    currentPOImport = {
      fileName: file.name,
      fileType: file.type || `application/${ext}`,
      fileBase64: base64,
      metadata: parsed.metadata || {},
      lines: parsed.lines.map(l => preparePOLine(l))
    };

    setPOStatus(`Parsed ${parsed.lines.length} line items from ${file.name}.`, "success");
    renderPOStaging();
  } catch (err) {
    console.error("PO import failed:", err);
    setPOStatus("Import failed: " + err.message, "error");
  }
}

function preparePOLine(raw) {
  const best = getBestPartMatch(raw.description, raw.color);
  return {
    include: true,
    qty: Number(raw.qty) || 0,
    description: String(raw.description || "").trim(),
    color: raw.color || "",
    store: raw.store || "",
    unitCost: Number(raw.unitCost || (raw.totalCost && raw.qty ? raw.totalCost / raw.qty : 0)) || 0,
    totalCost: Number(raw.totalCost || (raw.unitCost && raw.qty ? raw.unitCost * raw.qty : 0)) || 0,
    matchAction: best ? "match" : "create",
    matchedPartId: best ? best.id : "",
    newPartRackingType: best ? best.rackingType : "",
    newPartName: raw.description + (raw.color ? " (" + raw.color + ")" : "")
  };
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Failed to read file."));
    reader.readAsDataURL(file);
  });
}

// --- PDF parser ------------------------------------------------------------

async function parsePOFromPDF(file) {
  if (typeof pdfjsLib === "undefined") {
    throw new Error("PDF library not loaded. Check your internet connection.");
  }
  const arrayBuffer = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
  let fullText = "";
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    const items = content.items;
    if (!items.length) continue;
    const lines = [];
    let currentY = null;
    let currentLine = [];
    for (const it of items) {
      const y = Math.round(it.transform[5]);
      if (currentY === null || Math.abs(currentY - y) > 2) {
        if (currentLine.length) lines.push(currentLine);
        currentLine = [];
        currentY = y;
      }
      currentLine.push(it.str);
    }
    if (currentLine.length) lines.push(currentLine);
    fullText += lines.map(l => l.join(" ")).join("\n") + "\n";
  }
  return extractSunbeltStylePO(fullText);
}

function extractSunbeltStylePO(text) {
  const metadata = {};
  const supplierMatch = text.match(/dba\s+([\w\s&-]+?)(?:\s*\n|\s{2,}|[,•])/i);
  if (supplierMatch) metadata.supplier = supplierMatch[1].trim();

  // PO/Quote number — pdf.js often scrambles label/value across lines, so match
  // distinctive formats directly first, then fall back to label-based matching.
  // Sunbelt pattern: Q26-20336.00 (letter(s), 2+ digits, dash, digits, optional .NN)
  const qDistinctive = text.match(/\b([A-Z]{1,3}\d{2,}[-\d][\w]*(?:\.\d{2})?)\b/);
  const qLabeled = text.match(/(?:Quotation|Quote|Purchase\s*Order|P\.?O\.?)[\s:#]{0,8}([A-Z]{1,5}[-\d][\w.\-]{3,})/i);
  // Prefer the labeled match if it found something that looks PO-numbery;
  // otherwise use the distinctive pattern anywhere in the doc.
  if (qLabeled && /\d/.test(qLabeled[1])) metadata.poNumber = qLabeled[1];
  else if (qDistinctive && /\d/.test(qDistinctive[1]) && qDistinctive[1].length > 4) metadata.poNumber = qDistinctive[1];

  // Date — long-form dates are most reliable because they can't be confused
  // with other numbers. Fall back to M/D/YYYY near "Issued" (either side, since
  // pdf.js may put the date before OR after the label).
  const months = "January|February|March|April|May|June|July|August|September|October|November|December";
  const dLong = text.match(new RegExp(`\\b(${months})\\s+(\\d{1,2}),?\\s+(\\d{4})\\b`, "i"));
  if (dLong) {
    const monthIdx = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"]
      .indexOf(dLong[1].toLowerCase().substring(0,3)) + 1;
    metadata.date = `${dLong[3]}-${String(monthIdx).padStart(2,"0")}-${dLong[2].padStart(2,"0")}`;
  } else {
    // Try date BEFORE "Issued:" first (pdf.js order), then AFTER
    const dBefore = text.match(/(\d{1,2}\/\d{1,2}\/\d{2,4})\s*Issued:?/i);
    const dAfter = text.match(/(?:Issued|Order\s*Date|PO\s*Date):\s*(\d{1,2}\/\d{1,2}\/\d{2,4})/i);
    if (dBefore) metadata.date = isoDateFromUS(dBefore[1]);
    else if (dAfter) metadata.date = isoDateFromUS(dAfter[1]);
  }

  // Grand/section total — pdf.js may put the $ amount BEFORE or AFTER the label.
  // Must be $-prefixed so we don't accidentally grab weight-in-lbs values.
  const tBefore = text.match(/\$([\d,]+\.\d{2})[^$\n]{0,40}(?:Section\s*Total|Grand\s*Total|Order\s*Total)/i);
  const tAfter = text.match(/(?:Section\s*Total|Grand\s*Total|Order\s*Total)[^$\n]{0,40}\$([\d,]+\.\d{2})/i);
  if (tBefore) metadata.total = Number(tBefore[1].replace(/,/g, ""));
  else if (tAfter) metadata.total = Number(tAfter[1].replace(/,/g, ""));

  const lineRegex = /^\s*\((\d+)\)\s*-\s*(.+?)\s+(Green|Galvanized|Black|Blue|Red|Yellow|Gray|Grey|Orange)\s+\$?([\d,]+\.\d{2})\s*$/i;
  const storeHeaderRegex = /^\s*([A-Za-z.][A-Za-z0-9 .'\-]+?),\s*([A-Z]{2})\s*$/;
  const stockRegex = /^\s*STOCK\s*$/i;

  let currentStore = "";
  const lines = [];
  for (const raw of text.split("\n")) {
    const l = raw.trimEnd();
    if (stockRegex.test(l)) { currentStore = "STOCK"; continue; }
    const sh = l.match(storeHeaderRegex);
    if (sh && !/\$|\d{2,3}%|UPRIGHT|BEAM|CHANNEL|ARM/i.test(l)) {
      currentStore = `${sh[1].trim()}, ${sh[2]}`;
      continue;
    }
    const m = l.match(lineRegex);
    if (m) {
      const qty = parseInt(m[1], 10);
      const totalCost = parseFloat(m[4].replace(/,/g, ""));
      lines.push({
        qty,
        description: m[2].trim(),
        color: m[3],
        store: currentStore,
        unitCost: qty ? +(totalCost / qty).toFixed(2) : 0,
        totalCost
      });
    }
  }
  return { metadata, lines };
}

function isoDateFromUS(s) {
  const parts = s.split("/").map(n => n.trim());
  if (parts.length !== 3) return s;
  const [mo, da, yr] = parts;
  const y = yr.length === 2 ? "20" + yr : yr;
  return `${y}-${mo.padStart(2, "0")}-${da.padStart(2, "0")}`;
}

// --- Excel / CSV parsers ---------------------------------------------------

async function parsePOFromExcel(file) {
  if (typeof XLSX === "undefined") throw new Error("Excel library not loaded.");
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: "array" });
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(ws, { defval: "" });
  return extractFromSpreadsheetRows(rows);
}

async function parsePOFromCSV(file) {
  if (typeof XLSX === "undefined") throw new Error("CSV library not loaded.");
  const text = await file.text();
  const wb = XLSX.read(text, { type: "string" });
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(ws, { defval: "" });
  return extractFromSpreadsheetRows(rows);
}

function extractFromSpreadsheetRows(rows) {
  if (!rows.length) return { metadata: {}, lines: [] };

  const norm = s => String(s).toLowerCase().replace(/[^a-z0-9]/g, "");
  const firstKeys = Object.keys(rows[0]);
  const colMap = {};
  for (const key of firstKeys) {
    const n = norm(key);
    if (/qty|quantity|count/.test(n)) colMap.qty = key;
    else if (/^(desc|description|item|part|name|product)$/.test(n) || /description/.test(n)) {
      if (!colMap.description) colMap.description = key;
    }
    else if (/color|colour|finish/.test(n)) colMap.color = key;
    else if (/store|location|dest|ship/.test(n)) colMap.store = key;
    else if (/unit.*cost|unit.*price|costeach|priceeach|rate/.test(n)) colMap.unitCost = key;
    else if (/total|extended|ext|amount|linetotal/.test(n)) colMap.totalCost = key;
    else if (/cost|price/.test(n) && !colMap.unitCost) colMap.unitCost = key;
  }

  const lines = [];
  for (const r of rows) {
    const qty = Number(String(r[colMap.qty] || "").replace(/[^0-9.-]/g, ""));
    if (!qty || qty <= 0) continue;
    const desc = String(r[colMap.description] || "").trim();
    if (!desc) continue;
    const parseMoney = v => Number(String(v || "").replace(/[^0-9.-]/g, "")) || 0;
    const unitCost = parseMoney(r[colMap.unitCost]);
    const totalCost = parseMoney(r[colMap.totalCost]) || unitCost * qty;
    lines.push({
      qty,
      description: desc,
      color: String(r[colMap.color] || "").trim(),
      store: String(r[colMap.store] || "").trim(),
      unitCost: unitCost || (qty ? +(totalCost / qty).toFixed(2) : 0),
      totalCost
    });
  }
  return { metadata: {}, lines };
}

// --- Fuzzy part matching ---------------------------------------------------

function fuzzyScoreMatch(a, b) {
  const norm = s => String(s).toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  const A = new Set(norm(a).split(" ").filter(w => w.length > 1));
  const B = new Set(norm(b).split(" ").filter(w => w.length > 1));
  if (!A.size || !B.size) return 0;
  let overlap = 0;
  A.forEach(w => { if (B.has(w)) overlap++; });
  return overlap / Math.max(A.size, B.size);
}

function getBestPartMatch(description, color) {
  const desc = color ? `${description} ${color}` : description;
  let best = null, bestScore = 0;
  for (const p of (adminState.parts || [])) {
    const score = fuzzyScoreMatch(desc, p.name || "");
    if (score > bestScore && score >= 0.5) {
      bestScore = score;
      best = p;
    }
  }
  return best;
}

function rankedPartsForLine(description, color) {
  const desc = color ? `${description} ${color}` : description;
  return (adminState.parts || [])
    .map(p => ({ part: p, score: fuzzyScoreMatch(desc, p.name || "") }))
    .sort((a, b) => b.score - a.score)
    .map(x => x.part);
}

// --- Staging UI ------------------------------------------------------------

function renderPOStaging() {
  const host = qs("poImportStaging");
  if (!host || !currentPOImport) return;
  host.hidden = false;

  const meta = currentPOImport.metadata || {};
  const lines = currentPOImport.lines;
  // "Included" for save purposes = checkbox ON and action !== "skip"
  const included = lines.filter(l => l.include && l.matchAction !== "skip");
  const totalQty = included.reduce((s, l) => s + l.qty, 0);
  const totalValue = included.reduce((s, l) => s + l.totalCost, 0);
  const matchedCount = included.filter(l => l.matchAction === "match").length;
  const createCount = included.filter(l => l.matchAction === "create").length;
  const skipCount = lines.length - included.length;

  host.innerHTML = `
    <h3 style="margin-top:14px;">Review &amp; Save Receipt</h3>
    <p class="muted" style="margin-top:0;">Original file: <strong>${escapeHtml(currentPOImport.fileName)}</strong> — will be attached to the saved receipt.</p>

    <div class="po-staging-meta">
      <label>Date Received
        <input id="poStageDate" type="date" value="${escapeHtml(meta.date || new Date().toISOString().slice(0,10))}">
      </label>
      <label>Supplier
        <input id="poStageSupplier" type="text" value="${escapeHtml(meta.supplier || "")}">
      </label>
      <label>PO / Quote #
        <input id="poStagePO" type="text" value="${escapeHtml(meta.poNumber || "")}">
      </label>
      <label>Notes (optional)
        <input id="poStageNotes" type="text" placeholder="Anything to add to this receipt record">
      </label>
    </div>

    ${meta.total ? `<div class="po-staging-summary">PO stated total: <strong>${money(meta.total)}</strong> — the sum of your included lines should match this.</div>` : ""}

    <div class="po-staging-toolbar">
      <span><strong>${lines.length}</strong> parsed · <strong>${included.length}</strong> included · ${matchedCount} match / ${createCount} new / ${skipCount} skipped</span>
      <button type="button" class="secondary" id="poStageSelectAll">Include all</button>
      <button type="button" class="secondary" id="poStageSelectNone">Exclude all</button>
    </div>

    <div class="po-staging-wrap">
      <table class="po-staging-table">
        <thead>
          <tr>
            <th class="col-include">✓</th>
            <th class="col-qty">Qty</th>
            <th>Description (from PO)</th>
            <th class="col-store">Destination</th>
            <th class="col-cost">Unit $</th>
            <th class="col-cost">Total $</th>
            <th class="col-match">Match / Create / Skip</th>
          </tr>
        </thead>
        <tbody>
          ${lines.map((l, i) => renderPOStagingRow(l, i)).join("")}
        </tbody>
      </table>
    </div>

    <div class="po-staging-footer">
      <div class="totals">
        Included: <strong>${included.length}</strong> lines · <strong>${totalQty}</strong> units · <strong>${money(totalValue)}</strong>
      </div>
      <div>
        <button type="button" class="secondary" id="poStageCancel">Cancel Import</button>
        <button type="button" id="poStageCommit">Save Receipt &amp; Update Inventory</button>
      </div>
    </div>
  `;

  wirePOStagingEvents();
}

function renderPOStagingRow(line, i) {
  const rankedParts = rankedPartsForLine(line.description, line.color);
  const matchOptions = rankedParts.map(p =>
    `<option value="${escapeHtml(p.id)}"${p.id === line.matchedPartId ? " selected" : ""}>${escapeHtml(p.name)}${p.rackingType ? ` [${escapeHtml(p.rackingType)}]` : ""}</option>`
  ).join("");

  const rackingTypes = [...new Set((adminState.parts || []).map(p => p.rackingType).filter(Boolean))].sort();
  const rtOptions = rackingTypes.map(t =>
    `<option value="${escapeHtml(t)}"${t === line.newPartRackingType ? " selected" : ""}>${escapeHtml(t)}</option>`
  ).join("");

  let actionUI = "";
  if (line.matchAction === "match") {
    actionUI = `
      <select class="po-row-matched-part">
        <option value="">— Pick existing part —</option>
        ${matchOptions}
      </select>`;
  } else if (line.matchAction === "create") {
    actionUI = `
      <div class="po-new-part-inline">
        <div class="pnf-row">
          <label>Type:
            <select class="po-row-new-type">
              <option value="">—</option>
              ${rtOptions}
            </select>
          </label>
          <label style="flex:1;">Name:
            <input type="text" class="po-row-new-name" value="${escapeHtml(line.newPartName)}">
          </label>
        </div>
      </div>`;
  } else {
    actionUI = `<span class="muted" style="font-size:11px;">Line will be skipped.</span>`;
  }

  return `
    <tr class="${line.include ? "" : "excluded"}" data-po-line="${i}">
      <td class="col-include"><input type="checkbox" class="po-row-include" ${line.include ? "checked" : ""}></td>
      <td class="col-qty"><input type="number" class="po-row-qty" min="1" step="1" value="${line.qty}"></td>
      <td>
        <div style="font-weight:600;">${escapeHtml(line.description)}</div>
        <div class="muted" style="font-size:11px;">${line.color ? `Color: ${escapeHtml(line.color)}` : ""}</div>
      </td>
      <td class="col-store"><input type="text" class="po-row-store" value="${escapeHtml(line.store)}"></td>
      <td class="col-cost"><input type="number" class="po-row-unit-cost" min="0" step="0.01" value="${line.unitCost}"></td>
      <td class="col-cost"><strong>${money(line.totalCost)}</strong></td>
      <td class="col-match">
        <select class="po-row-action" style="width:100%;margin-bottom:4px;">
          <option value="match"${line.matchAction === "match" ? " selected" : ""}>Match existing part</option>
          <option value="create"${line.matchAction === "create" ? " selected" : ""}>+ Create new part</option>
          <option value="skip"${line.matchAction === "skip" ? " selected" : ""}>Skip this line</option>
        </select>
        ${actionUI}
      </td>
    </tr>
  `;
}

// Update just the toolbar summary line + footer totals, without rebuilding rows.
// Called after any change that affects counts/totals but doesn't change row structure.
function updatePOStagingTotals() {
  if (!currentPOImport) return;
  const lines = currentPOImport.lines;
  // "Included" for save purposes = checkbox ON and action !== "skip"
  const toBeSaved = lines.filter(l => l.include && l.matchAction !== "skip");
  const totalQty = toBeSaved.reduce((s, l) => s + l.qty, 0);
  const totalValue = toBeSaved.reduce((s, l) => s + l.totalCost, 0);
  const matchedCount = toBeSaved.filter(l => l.matchAction === "match").length;
  const createCount = toBeSaved.filter(l => l.matchAction === "create").length;
  const skipCount = lines.length - toBeSaved.length;
  const included = toBeSaved; // keep name for backwards clarity

  const toolbarSpan = document.querySelector(".po-staging-toolbar span");
  if (toolbarSpan) {
    toolbarSpan.innerHTML =
      `<strong>${lines.length}</strong> parsed · ` +
      `<strong>${included.length}</strong> included · ` +
      `${matchedCount} match / ${createCount} new / ${skipCount} skipped`;
  }
  const totalsDiv = document.querySelector(".po-staging-footer .totals");
  if (totalsDiv) {
    totalsDiv.innerHTML =
      `Included: <strong>${included.length}</strong> lines · ` +
      `<strong>${totalQty}</strong> units · ` +
      `<strong>${money(totalValue)}</strong>`;
  }
}

// Update just one row's visible Total $ cell (after qty or unit cost change)
function updatePOStagingRowTotal(rowIndex) {
  const row = currentPOImport && currentPOImport.lines[rowIndex];
  if (!row) return;
  const tr = document.querySelector(`tr[data-po-line="${rowIndex}"]`);
  if (!tr) return;
  const totalCell = tr.querySelectorAll(".col-cost")[1]; // second col-cost = Total $
  if (totalCell) totalCell.innerHTML = `<strong>${money(row.totalCost)}</strong>`;
}

// Re-render only the action-UI cell of one row (when user flips Match/Create/Skip).
// Avoids full-table rebuild so scroll position stays put.
function rerenderPOStagingRowAction(rowIndex) {
  const row = currentPOImport && currentPOImport.lines[rowIndex];
  if (!row) return;
  const tr = document.querySelector(`tr[data-po-line="${rowIndex}"]`);
  if (!tr) return;
  const matchCell = tr.querySelector(".col-match");
  if (!matchCell) return;

  // Rebuild just this cell's inner contents, keeping the <td> itself
  const rankedParts = rankedPartsForLine(row.description, row.color);
  const matchOptions = rankedParts.map(p =>
    `<option value="${escapeHtml(p.id)}"${p.id === row.matchedPartId ? " selected" : ""}>${escapeHtml(p.name)}${p.rackingType ? ` [${escapeHtml(p.rackingType)}]` : ""}</option>`
  ).join("");
  const rackingTypes = [...new Set((adminState.parts || []).map(p => p.rackingType).filter(Boolean))].sort();
  const rtOptions = rackingTypes.map(t =>
    `<option value="${escapeHtml(t)}"${t === row.newPartRackingType ? " selected" : ""}>${escapeHtml(t)}</option>`
  ).join("");

  let actionUI = "";
  if (row.matchAction === "match") {
    actionUI = `<select class="po-row-matched-part"><option value="">— Pick existing part —</option>${matchOptions}</select>`;
  } else if (row.matchAction === "create") {
    actionUI = `
      <div class="po-new-part-inline">
        <div class="pnf-row">
          <label>Type:
            <select class="po-row-new-type"><option value="">—</option>${rtOptions}</select>
          </label>
          <label style="flex:1;">Name:
            <input type="text" class="po-row-new-name" value="${escapeHtml(row.newPartName)}">
          </label>
        </div>
      </div>`;
  } else {
    actionUI = `<span class="muted" style="font-size:11px;">Line will be skipped.</span>`;
  }

  matchCell.innerHTML = `
    <select class="po-row-action" style="width:100%;margin-bottom:4px;">
      <option value="match"${row.matchAction === "match" ? " selected" : ""}>Match existing part</option>
      <option value="create"${row.matchAction === "create" ? " selected" : ""}>+ Create new part</option>
      <option value="skip"${row.matchAction === "skip" ? " selected" : ""}>Skip this line</option>
    </select>
    ${actionUI}
  `;

  // Rewire the sub-controls of this cell
  wirePOStagingRowActionCell(matchCell, rowIndex);
}

// Wire up just the action dropdown + its sub-widgets for one row
function wirePOStagingRowActionCell(matchCell, rowIndex) {
  const row = currentPOImport.lines[rowIndex];
  const actionSel = matchCell.querySelector(".po-row-action");
  if (actionSel) actionSel.addEventListener("change", e => {
    row.matchAction = e.target.value;
    rerenderPOStagingRowAction(rowIndex); // in-place, no scroll loss
    updatePOStagingTotals();
  });
  const matchSel = matchCell.querySelector(".po-row-matched-part");
  if (matchSel) matchSel.addEventListener("change", e => {
    row.matchedPartId = e.target.value;
    const picked = adminState.parts.find(p => p.id === e.target.value);
    if (picked) row.newPartRackingType = picked.rackingType || "";
  });
  const typeSel = matchCell.querySelector(".po-row-new-type");
  if (typeSel) typeSel.addEventListener("change", e => {
    row.newPartRackingType = e.target.value;
  });
  const nameInp = matchCell.querySelector(".po-row-new-name");
  if (nameInp) nameInp.addEventListener("input", e => {
    row.newPartName = e.target.value;
  });
}

function wirePOStagingEvents() {
  const host = qs("poImportStaging");
  if (!host) return;

  qs("poStageSelectAll").addEventListener("click", () => {
    currentPOImport.lines.forEach(l => l.include = true);
    // Toggle row classes in place + sync checkboxes + recompute totals (no full rerender)
    host.querySelectorAll("tr[data-po-line]").forEach(tr => {
      tr.classList.remove("excluded");
      const cb = tr.querySelector(".po-row-include");
      if (cb) cb.checked = true;
    });
    updatePOStagingTotals();
  });
  qs("poStageSelectNone").addEventListener("click", () => {
    currentPOImport.lines.forEach(l => l.include = false);
    host.querySelectorAll("tr[data-po-line]").forEach(tr => {
      tr.classList.add("excluded");
      const cb = tr.querySelector(".po-row-include");
      if (cb) cb.checked = false;
    });
    updatePOStagingTotals();
  });
  qs("poStageCancel").addEventListener("click", () => {
    if (confirm("Cancel this import? Nothing will be saved.")) resetPOImport(true);
  });
  qs("poStageCommit").addEventListener("click", commitPOReceipt);

  host.querySelectorAll("tr[data-po-line]").forEach(tr => {
    const i = Number(tr.dataset.poLine);
    const row = currentPOImport.lines[i];

    tr.querySelector(".po-row-include").addEventListener("change", e => {
      row.include = e.target.checked;
      tr.classList.toggle("excluded", !row.include);
      updatePOStagingTotals();
    });
    tr.querySelector(".po-row-qty").addEventListener("input", e => {
      row.qty = Number(e.target.value) || 0;
      row.totalCost = +(row.unitCost * row.qty).toFixed(2);
      updatePOStagingRowTotal(i);
      updatePOStagingTotals();
    });
    tr.querySelector(".po-row-unit-cost").addEventListener("input", e => {
      row.unitCost = Number(e.target.value) || 0;
      row.totalCost = +(row.unitCost * row.qty).toFixed(2);
      updatePOStagingRowTotal(i);
      updatePOStagingTotals();
    });
    tr.querySelector(".po-row-store").addEventListener("input", e => {
      row.store = e.target.value;
    });

    // Action-cell wiring (dropdown + whatever sub-UI it shows) is extracted so
    // that flipping Match/Create/Skip only rebuilds this one cell, not the whole row.
    wirePOStagingRowActionCell(tr.querySelector(".col-match"), i);
  });
}

// --- Commit (save) ---------------------------------------------------------

async function commitPOReceipt() {
  if (!currentPOImport) return;
  if (!requireAdminUser()) return;

  const date = qs("poStageDate").value;
  const supplier = qs("poStageSupplier").value.trim();
  const po = qs("poStagePO").value.trim();
  const notes = qs("poStageNotes").value.trim();

  if (!date) return showAdminMessage("Please enter the receipt date.", true);

  const included = currentPOImport.lines.filter(l => l.include && l.matchAction !== "skip");
  if (!included.length) return showAdminMessage("No lines selected. Include at least one line.", true);

  for (let i = 0; i < included.length; i++) {
    const l = included[i];
    if (!l.qty || l.qty <= 0) return showAdminMessage(`Line "${l.description}": quantity must be greater than zero.`, true);
    if (!l.unitCost || l.unitCost <= 0) return showAdminMessage(`Line "${l.description}": unit cost must be greater than zero.`, true);
    if (l.matchAction === "match" && !l.matchedPartId) {
      return showAdminMessage(`Line "${l.description}": pick a part to match, create a new part, or skip.`, true);
    }
    if (l.matchAction === "create") {
      if (!l.newPartRackingType) return showAdminMessage(`Line "${l.description}": pick a racking type for the new part.`, true);
      if (!l.newPartName || !l.newPartName.trim()) return showAdminMessage(`Line "${l.description}": enter a name for the new part.`, true);
    }
  }

  const seenPartIds = new Set();
  for (const l of included.filter(x => x.matchAction === "match")) {
    if (seenPartIds.has(l.matchedPartId)) {
      const p = adminState.parts.find(p => p.id === l.matchedPartId);
      return showAdminMessage(`Part "${p ? p.name : l.matchedPartId}" matches more than one line. Change one of them to a different part, skip it, or edit the PO to combine them.`, true);
    }
    seenPartIds.add(l.matchedPartId);
  }

  const totalQty = included.reduce((s, l) => s + l.qty, 0);
  const totalValue = included.reduce((s, l) => s + l.totalCost, 0);
  const matchCnt = included.filter(l => l.matchAction === "match").length;
  const createCnt = included.filter(l => l.matchAction === "create").length;

  const confirmMsg = [
    `Save receipt from ${currentPOImport.fileName}?`,
    ``,
    `Supplier: ${supplier || "(none)"}`,
    `PO #: ${po || "(none)"}`,
    `Date: ${date}`,
    ``,
    `${included.length} line items — ${matchCnt} will bump existing parts, ${createCnt} will create new parts.`,
    `Total: ${totalQty} units, ${money(totalValue)}`,
    ``,
    `This will update inventory immediately.`
  ].join("\n");
  if (!confirm(confirmMsg)) return;

  const btn = qs("poStageCommit");
  const user = getAdminUser();
  btn.disabled = true;
  btn.textContent = "Saving…";

  try {
    const receiptRef = db.collection("receipts").doc();
    const receiptId = receiptRef.id;
    const createLines = included.filter(l => l.matchAction === "create");
    const createPartRefs = createLines.map(() => db.collection("parts").doc());

    await db.runTransaction(async tx => {
      const matchLines = included.filter(l => l.matchAction === "match");
      const matchRefs = matchLines.map(l => db.collection("parts").doc(l.matchedPartId));
      const matchDocs = await Promise.all(matchRefs.map(r => tx.get(r)));
      for (let i = 0; i < matchDocs.length; i++) {
        if (!matchDocs[i].exists) throw new Error(`Part ${matchLines[i].description} no longer exists in inventory.`);
      }

      const now = firebase.firestore.FieldValue.serverTimestamp();
      const lineItemsForDoc = [];
      let docQty = 0, docValue = 0;

      for (let i = 0; i < matchLines.length; i++) {
        const l = matchLines[i];
        const data = matchDocs[i].data();
        const beforeQty = Number(data.currentQuantity || 0);
        const beforeCost = Number(data.costEach || 0);
        const costChanged = Math.abs(l.unitCost - beforeCost) > 0.001;

        tx.update(matchRefs[i], {
          currentQuantity: beforeQty + l.qty,
          costEach: l.unitCost,
          updatedAt: now
        });

        tx.set(db.collection("inventory_movements").doc(), {
          timestamp: now,
          type: "RECEIPT",
          partId: l.matchedPartId,
          partName: data.name || "",
          rackingType: data.rackingType || "",
          quantityChange: l.qty,
          beforeQuantity: beforeQty,
          afterQuantity: beforeQty + l.qty,
          user,
          details: { receiptId, supplier, po, costEach: l.unitCost, previousCost: beforeCost, importedFromPO: true, poStore: l.store }
        });

        lineItemsForDoc.push({
          partId: l.matchedPartId,
          partName: data.name || "",
          rackingType: data.rackingType || "",
          qtyReceived: l.qty,
          costEach: l.unitCost,
          previousCost: beforeCost,
          costChanged,
          previousQuantity: beforeQty,
          newQuantity: beforeQty + l.qty,
          lineTotal: l.totalCost,
          createdPart: false,
          poStore: l.store,
          poDescription: l.description,
          poColor: l.color
        });
        docQty += l.qty;
        docValue += l.totalCost;
      }

      for (let i = 0; i < createLines.length; i++) {
        const l = createLines[i];
        const partRef = createPartRefs[i];
        tx.set(partRef, {
          id: partRef.id,  // mirror the doc id into the body for consistency with manually-added parts
          name: l.newPartName.trim(),
          rackingType: l.newPartRackingType,
          startingQuantity: l.qty,
          currentQuantity: l.qty,
          costEach: l.unitCost,
          lowStockThreshold: 0,
          createdAt: now,
          updatedAt: now,
          createdByImport: true
        });

        tx.set(db.collection("inventory_movements").doc(), {
          timestamp: now,
          type: "RECEIPT_NEW_PART",
          partId: partRef.id,
          partName: l.newPartName,
          rackingType: l.newPartRackingType,
          quantityChange: l.qty,
          beforeQuantity: 0,
          afterQuantity: l.qty,
          user,
          details: { receiptId, supplier, po, costEach: l.unitCost, importedFromPO: true, poStore: l.store }
        });

        lineItemsForDoc.push({
          partId: partRef.id,
          partName: l.newPartName,
          rackingType: l.newPartRackingType,
          qtyReceived: l.qty,
          costEach: l.unitCost,
          previousCost: 0,
          costChanged: false,
          previousQuantity: 0,
          newQuantity: l.qty,
          lineTotal: l.totalCost,
          createdPart: true,
          poStore: l.store,
          poDescription: l.description,
          poColor: l.color
        });
        docQty += l.qty;
        docValue += l.totalCost;
      }

      tx.set(receiptRef, {
        receiptId,
        date,
        supplier,
        po,
        notes,
        lineItems: lineItemsForDoc,
        totalQty: docQty,
        totalValue: docValue,
        recordedBy: user,
        createdAt: now,
        importedFromPO: true,
        poSource: {
          filename: currentPOImport.fileName,
          fileType: currentPOImport.fileType,
          fileBase64: currentPOImport.fileBase64
        },
        poMetadata: currentPOImport.metadata || {}
      });

      tx.set(db.collection("audit_log").doc(), {
        timestamp: now,
        action: "IMPORT_PO_RECEIPT",
        target: receiptId,
        user,
        details: {
          supplier, po, date,
          lineCount: lineItemsForDoc.length,
          totalQty: docQty,
          totalValue: docValue,
          fileName: currentPOImport.fileName,
          matchedCount: matchLines.length,
          createdCount: createLines.length
        }
      });
    });

    showAdminMessage(`Receipt saved from ${currentPOImport.fileName} — ${included.length} lines, ${totalQty} units, ${money(totalValue)}.`, false);
    resetPOImport(true);
  } catch (err) {
    console.error("PO commit failed:", err);
    showAdminMessage("Save failed: " + err.message, true);
    btn.disabled = false;
    btn.textContent = "Save Receipt & Update Inventory";
  }
}

function resetPOImport(alsoClearFile) {
  currentPOImport = null;
  const staging = qs("poImportStaging");
  if (staging) { staging.innerHTML = ""; staging.hidden = true; }
  if (alsoClearFile) {
    const input = qs("poImportFileInput");
    if (input) input.value = "";
    setPOStatus("");
  }
}

// --- Wiring ----------------------------------------------------------------

function wirePOImport() {
  const input = qs("poImportFileInput");
  const zone = qs("poDropzone");
  if (!input || !zone) return;

  input.addEventListener("change", e => {
    const file = e.target.files && e.target.files[0];
    if (file) handlePOImportFile(file);
  });

  ["dragenter", "dragover"].forEach(evt => {
    zone.addEventListener(evt, e => {
      e.preventDefault();
      e.stopPropagation();
      zone.classList.add("drag-over");
    });
  });
  ["dragleave", "drop"].forEach(evt => {
    zone.addEventListener(evt, e => {
      e.preventDefault();
      e.stopPropagation();
      zone.classList.remove("drag-over");
    });
  });
  zone.addEventListener("drop", e => {
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) handlePOImportFile(file);
  });
}

document.addEventListener("DOMContentLoaded", () => {
  startAdmin();
  wirePOImport();
});
