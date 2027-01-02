// PromptVeil web dashboard. Asks the PromptVeil extension in this browser
// for read-only summaries (externally_connectable: this origin only) and
// shows them. The extension answers with counts, type and site names and
// setting values; it never sends a real value or a stand-in, and it offers
// no request that changes anything. Every element is built with text
// nodes; nothing here loads or sends anything else.
"use strict";

(() => {
  // Store builds. Edge's ID is known once the listing is approved.
  const STORE_IDS = ["bnmjgegknliodcboggkjhkkgfhojngbf"];
  const ID_PATTERN = /^[a-p]{32}$/;
  const TIMEOUT_MS = 3000;
  const REFRESH_MS = 30000;

  const TYPE_LABELS = {
    PERSON: "Names",
    ORG: "Organisations",
    ADDRESS: "Addresses",
    EMAIL: "Email addresses",
    PHONE: "Phone numbers",
    CARD: "Card numbers",
    BANK: "Bank accounts",
    NATIONAL_ID: "ID numbers",
    SECRET: "Keys and passwords",
    IP: "IP addresses",
    CRYPTO: "Crypto addresses",
    DOB: "Dates of birth",
    DATE: "Dates",
    PASSPORT: "Passport numbers",
    POSTCODE: "Postcodes",
    CUSTOM: "Custom terms",
    CONCEPT: "Private topics",
  };
  const SITE_LABELS = {
    chatgpt: "ChatGPT",
    claude: "Claude",
    gemini: "Gemini",
  };
  const MODE_LABELS = {
    auto: "Mask automatically",
    review: "Review every send",
    off: "Off",
  };
  const POLICY_LABELS = {
    off: "never masked",
    only: "only listed values",
    except: "all but listed values",
  };

  const $ = (id) => document.getElementById(id);
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const svg = (tag, attrs) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attrs)) {
      node.setAttribute(key, String(value));
    }
    return node;
  };
  const number = (n) => new Intl.NumberFormat().format(n);
  const typeLabel = (type) => TYPE_LABELS[type] || type;

  /** The extension IDs to try: ?id= (development builds) first. */
  function candidateIds() {
    const asked = new URLSearchParams(location.search).get("id");
    const ids = [];
    if (asked && ID_PATTERN.test(asked)) ids.push(asked);
    for (const id of STORE_IDS) if (!ids.includes(id)) ids.push(id);
    return ids;
  }

  /** One request; resolves with the answer or null (no such extension). */
  function ask(id, type) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (value) => {
        if (done) return;
        done = true;
        resolve(value);
      };
      const timer = setTimeout(() => finish(null), TIMEOUT_MS);
      try {
        chrome.runtime.sendMessage(id, { v: 1, type }, (response) => {
          clearTimeout(timer);
          // Reading lastError marks it handled (no extension with this ID).
          if (chrome.runtime.lastError) finish(null);
          else finish(response ?? null);
        });
      } catch {
        clearTimeout(timer);
        finish(null);
      }
    });
  }

  const canMessage = () =>
    typeof chrome !== "undefined" &&
    chrome !== null &&
    typeof chrome.runtime === "object" &&
    chrome.runtime !== null &&
    typeof chrome.runtime.sendMessage === "function";

  let extensionId = null;

  async function findExtension() {
    if (!canMessage()) return null;
    for (const id of candidateIds()) {
      const answer = await ask(id, "status");
      if (answer && answer.v === 1) return { id, answer };
    }
    return null;
  }

  function showMissing() {
    $("content").hidden = true;
    const state = $("state");
    state.replaceChildren(
      el("h2", "", "PromptVeil was not found in this browser"),
      el(
        "p",
        "",
        "Install PromptVeil for Chrome or Edge, then reload this page. The dashboard works only in the browser where PromptVeil is installed, and only on this site.",
      ),
    );
    const link = el("a", "button", "How to install");
    link.href = "./#install";
    state.append(link);
  }

  function renderStatus(status) {
    $("version").textContent = `PromptVeil ${status.version}`;
    const sites = $("sites");
    sites.replaceChildren();
    for (const site of status.sites) {
      const card = el("div", "card");
      const row = el("div", "status-row");
      row.append(el("h3", "", site.name || SITE_LABELS[site.id] || site.id));
      let pill;
      if (!status.enabled) pill = el("span", "pill bad", "Off everywhere");
      else if (!site.enabled) pill = el("span", "pill bad", "Off");
      else if (site.paused) pill = el("span", "pill warn", "Paused");
      else pill = el("span", "pill good", "Protected");
      row.append(pill);
      card.append(row);
      let detail = "Messages are checked before they are sent.";
      if (!status.enabled) detail = "PromptVeil is switched off.";
      else if (!site.enabled) detail = "Switched off for this site.";
      else if (site.pauseEnds) {
        detail = `Paused until ${new Date(site.pauseEnds).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`;
      }
      card.append(el("p", "", detail));
      sites.append(card);
    }
  }

  function tile(value, what) {
    const node = el("div", "card tile");
    node.append(el("div", "value", number(value)), el("div", "what", what));
    return node;
  }

  /** Bars for a count map, largest first. */
  function hbars(container, entries, label) {
    container.replaceChildren();
    const rows = entries.filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
    if (rows.length === 0) {
      container.append(el("p", "note", "Nothing yet."));
      return;
    }
    const max = Math.max(...rows.map(([, n]) => n));
    for (const [key, n] of rows) {
      const row = el("div", "hbar");
      const track = el("div", "track");
      const fill = el("div", "fill");
      fill.style.width = `${Math.max(2, (100 * n) / max)}%`;
      track.append(fill);
      row.append(el("span", "", label(key)), track, el("span", "n", number(n)));
      container.append(row);
    }
  }

  /** Values masked per day: thin bars on a recessive grid, hover labels. */
  function dailyChart(days) {
    const box = $("daily");
    box.replaceChildren();
    const width = 640;
    const height = 180;
    const left = 32;
    const bottom = 22;
    const top = 8;
    const plotW = width - left - 4;
    const plotH = height - top - bottom;
    const max = Math.max(4, ...days.map((d) => d.masked));
    const step = Math.pow(10, Math.floor(Math.log10(max)));
    const tick = max / step > 5 ? step * 2 : step;
    const yMax = Math.ceil(max / tick) * tick;
    const chart = svg("svg", {
      viewBox: `0 0 ${width} ${height}`,
      role: "img",
      "aria-label": `Values masked per day over the last ${days.length} days; the table below has the numbers.`,
    });
    for (let y = 0; y <= yMax; y += tick) {
      const py = top + plotH - (plotH * y) / yMax;
      chart.append(
        svg("line", { class: "gridline", x1: left, x2: width, y1: py, y2: py }),
      );
      const text = svg("text", {
        class: "axis",
        x: left - 6,
        y: py + 4,
        "text-anchor": "end",
      });
      text.textContent = number(y);
      chart.append(text);
    }
    const slot = plotW / days.length;
    const barW = Math.max(3, Math.min(14, slot - 4));
    const tip = el("div", "tip");
    tip.hidden = true;
    days.forEach((day, i) => {
      const x = left + i * slot + (slot - barW) / 2;
      const h = (plotH * day.masked) / yMax;
      const hit = svg("rect", {
        class: "hit",
        x: left + i * slot,
        y: top,
        width: slot,
        height: plotH,
      });
      const bar = svg("path", {
        class: "bar",
        d:
          h <= 0
            ? `M${x},${top + plotH}h${barW}`
            : `M${x},${top + plotH}v${-Math.max(0, h - 4)}a4,4 0 0 1 4,-4h${barW - 8}a4,4 0 0 1 4,4v${Math.max(0, h - 4)}z`,
      });
      const show = () => {
        bar.classList.add("on");
        tip.textContent = `${day.day}: ${number(day.masked)} masked`;
        tip.style.left = `${(100 * (x + barW / 2)) / width}%`;
        tip.style.top = `${(100 * (top + plotH - h)) / height}%`;
        tip.hidden = false;
      };
      const hide = () => {
        bar.classList.remove("on");
        tip.hidden = true;
      };
      hit.addEventListener("pointerenter", show);
      hit.addEventListener("pointerleave", hide);
      chart.append(hit, bar);
      if (i === 0 || i === days.length - 1 || i % 7 === 0) {
        const label = svg("text", {
          class: "axis",
          x: x + barW / 2,
          y: height - 6,
          "text-anchor": "middle",
        });
        label.textContent = day.day.slice(5);
        chart.append(label);
      }
    });
    box.append(chart, tip);
  }

  function renderLog(summary) {
    const sum = (key) => summary.days.reduce((s, d) => s + d[key], 0);
    $("tiles").replaceChildren(
      tile(sum("masked"), "values masked"),
      tile(sum("restored"), "values restored in replies"),
      tile(sum("blocked"), "sends or saves stopped"),
      tile(sum("released"), "values sent as written"),
      tile(sum("uploaded"), "files uploaded after a warning"),
    );
    dailyChart(summary.days);
    const body = $("daily-table").tBodies[0];
    body.replaceChildren();
    for (const day of [...summary.days].reverse()) {
      const row = el("tr");
      row.append(
        el("td", "", day.day),
        el("td", "n", number(day.masked)),
        el("td", "n", number(day.restored)),
        el("td", "n", number(day.blocked)),
        el("td", "n", number(day.released)),
        el("td", "n", number(day.uploaded ?? 0)),
      );
      body.append(row);
    }
    hbars($("by-type"), Object.entries(summary.maskedByType), typeLabel);
    hbars(
      $("by-site"),
      Object.entries(summary.maskedBySite),
      (s) => SITE_LABELS[s] || s,
    );
    hbars(
      $("risk"),
      [
        ["low", summary.risk.low],
        ["medium", summary.risk.medium],
        ["high", summary.risk.high],
      ],
      (level) => ({ low: "Low", medium: "Medium", high: "High" })[level],
    );
  }

  function renderSettings(s) {
    const list = $("settings");
    list.replaceChildren();
    const add = (term, value) =>
      list.append(el("dt", "", term), el("dd", "", value));
    const yes = (flag) => (flag ? "On" : "Off");
    add("Mode", MODE_LABELS[s.mode] || s.mode);
    add(
      "Delete unused stand-ins",
      s.retentionDays === 0 ? "Never" : `After ${s.retentionDays} days`,
    );
    add(
      "Risk meter",
      s.riskMeter.enabled
        ? s.riskMeter.confirmOnHigh
          ? "On, asks before a high-risk send"
          : "On"
        : "Off",
    );
    add("Show real values on hover", yes(s.restoreTooltips));
    add("Notices for stopped sends", yes(s.notices));
    add("Leave well-known public names", yes(s.keepPublicNames));
    add("Keep the city in addresses", yes(s.keepCity));
    add("Mask private IP addresses", yes(s.maskPrivateIps));
    add(
      "Home regions",
      s.homeRegions.length === 0 ? "Not set" : s.homeRegions.join(", "),
    );
    add(
      "Types with their own rule",
      s.policies.length === 0
        ? "None: every type is masked"
        : s.policies
            .map((p) => {
              const [type, subtype] = p.target.split(":");
              return `${typeLabel(type)}${subtype ? ` (${subtype})` : ""}: ${POLICY_LABELS[p.mode] || p.mode}`;
            })
            .join("; "),
    );
    add(
      "Work profiles",
      s.workProfiles === 0
        ? "None"
        : `${s.workProfiles}${s.sitesOnWorkProfile.length > 0 ? `, used on ${s.sitesOnWorkProfile.map((x) => SITE_LABELS[x] || x).join(" and ")}` : ""}`,
    );
  }

  async function refresh() {
    if (extensionId === null) return;
    const [status, log, settings] = await Promise.all([
      ask(extensionId, "status"),
      ask(extensionId, "log-summary"),
      ask(extensionId, "settings"),
    ]);
    if (!status || !status.ok) {
      extensionId = null;
      showMissing();
      return;
    }
    renderStatus(status.data);
    if (log && log.ok) {
      $("log").hidden = false;
      $("log-state").hidden = true;
      renderLog(log.data);
    } else {
      $("log").hidden = true;
      $("log-state").hidden = false;
      $("log-state").textContent =
        "PromptVeil couldn't read its privacy log just now. Try again in a moment.";
    }
    if (settings && settings.ok) renderSettings(settings.data);
    $("refreshed").textContent = `Updated ${new Date().toLocaleTimeString()}`;
  }

  async function start() {
    const found = await findExtension();
    if (found === null || !found.answer.ok) {
      showMissing();
      return;
    }
    extensionId = found.id;
    $("state").hidden = true;
    $("content").hidden = false;
    await refresh();
    setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, REFRESH_MS);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") void refresh();
    });
  }

  $("open-options").addEventListener("click", () => {
    if (extensionId !== null) void ask(extensionId, "open-options");
  });

  void start();
})();
