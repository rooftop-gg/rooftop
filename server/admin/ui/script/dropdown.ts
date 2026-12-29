/** Custom accessible dropdowns with icons, avatars, counts, live search, keyboard navigation, and enhanced search inputs. */
export const DROPDOWN = String.raw`const ddState = { open: null, portal: null, onDocDown: null, onDocKey: null, onWinMove: null };

function closeDropdown(returnFocus) {
  const cur = ddState.open;
  if (!cur) return;
  ddState.open = null;
  cur.btn.setAttribute("aria-expanded", "false");
  cur.host.classList.remove("open");
  if (ddState.portal) { ddState.portal.remove(); ddState.portal = null; }
  if (ddState.onDocDown) { document.removeEventListener("pointerdown", ddState.onDocDown, true); ddState.onDocDown = null; }
  if (ddState.onDocKey) { document.removeEventListener("keydown", ddState.onDocKey, true); ddState.onDocKey = null; }
  if (ddState.onWinMove) { window.removeEventListener("resize", ddState.onWinMove); window.removeEventListener("scroll", ddState.onWinMove, true); ddState.onWinMove = null; }
  if (returnFocus) cur.btn.focus();
}

function ddVisualHtml(opt) {
  if (!opt) return "";
  if (opt.avatar) return opt.avatar;
  if (opt.badge) return '<span class="dd-badge ' + esc(opt.tone || "") + '">' + esc(opt.badge) + "</span>";
  if (opt.dot) return '<i class="dd-dot ' + esc(opt.dot) + '" aria-hidden="true"></i>';
  if (opt.icon) return '<span class="dd-ico ' + esc(opt.tone || "") + '">' + ico(opt.icon) + "</span>";
  return "";
}

function positionMenu(btn, menu) {
  const r = btn.getBoundingClientRect();
  const vw = window.innerWidth, vh = window.innerHeight;
  const minW = Math.max(Math.round(r.width), 210);
  menu.style.minWidth = minW + "px";
  menu.style.maxWidth = Math.min(320, vw - 16) + "px";
  menu.style.left = "0px";
  menu.style.top = "0px";
  const mw = menu.offsetWidth || minW;
  const mh = menu.offsetHeight || 260;
  let left = document.documentElement.dir === "rtl" ? r.right - mw : r.left;
  if (left + mw > vw - 8) left = Math.max(8, r.right - mw);
  if (left < 8) left = Math.min(vw - mw - 8, Math.max(8, r.left));
  let top = r.bottom + 6;
  if (top + mh > vh - 8 && r.top - mh - 6 > 8) top = r.top - mh - 6;
  else if (top + mh > vh - 8) top = Math.max(8, vh - mh - 8);
  menu.style.left = Math.round(left) + "px";
  menu.style.top = Math.round(top) + "px";
}

function openDropdown(host) {
  const cfg = host._ddCfg;
  const btn = host.querySelector(".dd-btn");
  if (!cfg || !btn || cfg.disabled) return;
  if (ddState.open?.host === host) return closeDropdown(true);
  closeDropdown(false);

  const menu = document.createElement("div");
  menu.className = "dd-menu";
  menu.setAttribute("role", "listbox");
  if (cfg.ariaLabel) menu.setAttribute("aria-label", cfg.ariaLabel);

  const searchable = cfg.searchable ?? cfg.options.length > 6;
  let query = "";
  let activeIdx = Math.max(0, cfg.options.findIndex((o) => o.value === cfg.value));

  const searchWrap = searchable ? document.createElement("div") : null;
  let searchInput = null;
  if (searchWrap) {
    searchWrap.className = "dd-search";
    searchWrap.innerHTML = ico("search") + '<input type="search" class="dd-search-in" placeholder="' + esc(cfg.searchPlaceholder || tr("Filtrer...", "Filter...")) + '" autocomplete="off" spellcheck="false">';
    searchInput = searchWrap.querySelector("input");
    menu.appendChild(searchWrap);
  }

  const listEl = document.createElement("div");
  listEl.className = "dd-list";
  menu.appendChild(listEl);

  const visibleOpts = () => {
    const q = query.trim().toLocaleLowerCase(ADMIN_INTL);
    return q ? cfg.options.filter((o) => (o.label + " " + (o.hint || "") + " " + (o.badge || "")).toLocaleLowerCase(ADMIN_INTL).includes(q)) : cfg.options;
  };

  const paintList = () => {
    const shown = visibleOpts();
    if (activeIdx >= shown.length) activeIdx = Math.max(0, shown.length - 1);
    if (!shown.length) {
      listEl.innerHTML = '<div class="dd-empty">' + ico("search") + "<span>" + esc(tr("Aucun résultat", "No results")) + "</span></div>";
      return;
    }
    listEl.innerHTML = shown.map((o, i) => {
      const selected = o.value === cfg.value;
      const lit = i === activeIdx;
      return '<button type="button" class="dd-opt' + (selected ? " is-selected" : "") + (lit ? " is-active" : "") + (o.value === "" ? " is-reset" : "") + '" role="option" aria-selected="' + selected + '" data-dd-idx="' + i + '">'
        + ddVisualHtml(o)
        + '<span class="dd-opt-text"><span>' + esc(o.label) + "</span>" + (o.hint ? '<small class="dd-opt-hint">' + esc(o.hint) + "</small>" : "") + "</span>"
        + (o.count ? '<span class="dd-count">' + o.count + "</span>" : "")
        + (selected ? '<span class="dd-check">' + ico("check") + "</span>" : "")
        + "</button>";
    }).join("");
  };

  const pick = (opt) => {
    if (!opt) return;
    const prev = cfg.value;
    cfg.value = opt.value;
    renderDropdown(host, cfg);
    closeDropdown(true);
    if (opt.value !== prev) cfg.onChange?.(opt.value);
  };

  listEl.onclick = (e) => {
    const b = e.target.closest("[data-dd-idx]");
    if (!b) return;
    pick(visibleOpts()[Number(b.dataset.ddIdx)]);
  };
  listEl.onmousemove = (e) => {
    const b = e.target.closest("[data-dd-idx]");
    if (!b) return;
    const idx = Number(b.dataset.ddIdx);
    if (idx === activeIdx) return;
    activeIdx = idx;
    listEl.querySelectorAll(".dd-opt").forEach((el, i) => el.classList.toggle("is-active", i === activeIdx));
  };
  if (searchInput) {
    searchInput.oninput = () => { query = searchInput.value; activeIdx = 0; paintList(); positionMenu(btn, menu); };
  }

  paintList();
  document.body.appendChild(menu);
  positionMenu(btn, menu);
  host.classList.add("open");
  btn.setAttribute("aria-expanded", "true");
  ddState.open = { host, btn, menu };
  ddState.portal = menu;

  if (searchInput) searchInput.focus();
  else listEl.querySelector(".is-selected, .dd-opt")?.scrollIntoView({ block: "nearest" });

  ddState.onDocDown = (e) => {
    if (!menu.contains(e.target) && !host.contains(e.target)) closeDropdown(false);
  };
  ddState.onDocKey = (e) => {
    const shown = visibleOpts();
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeDropdown(true); }
    else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (shown.length) { activeIdx = (activeIdx + 1) % shown.length; paintList(); listEl.querySelector(".is-active")?.scrollIntoView({ block: "nearest" }); }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (shown.length) { activeIdx = (activeIdx - 1 + shown.length) % shown.length; paintList(); listEl.querySelector(".is-active")?.scrollIntoView({ block: "nearest" }); }
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (shown[activeIdx]) pick(shown[activeIdx]);
    } else if (e.key === "Tab") {
      closeDropdown(false);
    }
  };
  ddState.onWinMove = (e) => {
    if (e.type === "scroll" && menu.contains(e.target)) return;
    positionMenu(btn, menu);
  };
  document.addEventListener("pointerdown", ddState.onDocDown, true);
  document.addEventListener("keydown", ddState.onDocKey, true);
  window.addEventListener("resize", ddState.onWinMove);
  window.addEventListener("scroll", ddState.onWinMove, true);
}

/** Renders a styled custom dropdown into a host container. */
function renderDropdown(host, cfg) {
  if (!host) return;
  host._ddCfg = cfg;
  const selected = cfg.options.find((o) => o.value === cfg.value);
  const active = cfg.value !== "" && cfg.clearable !== false;
  const label = (cfg.clearable && cfg.value === "") ? cfg.placeholder : (selected ? selected.label : cfg.placeholder);
  const visual = (cfg.clearable && cfg.value === "")
    ? (cfg.icon ? '<span class="dd-ico">' + ico(cfg.icon) + "</span>" : "")
    : (selected && (selected.avatar || selected.badge || selected.dot || selected.icon)
      ? ddVisualHtml(selected)
      : cfg.icon ? '<span class="dd-ico">' + ico(cfg.icon) + "</span>" : "");
  const countHtml = selected && selected.count && cfg.value !== "" ? '<span class="dd-pill-count">' + selected.count + "</span>" : "";
  const clearHtml = active && cfg.clearable ? '<span class="dd-clear" role="button" tabindex="-1" aria-label="' + esc(tr("Effacer le filtre", "Clear filter")) + '">' + ico("x") + "</span>" : "";
  host.classList.toggle("is-on", Boolean(active));
  host.classList.toggle("is-disabled", Boolean(cfg.disabled));
  host.innerHTML = '<button type="button" class="dd-btn' + (active ? " on" : "") + (cfg.compact ? " dd-compact" : "") + '" aria-haspopup="listbox" aria-expanded="' + (ddState.open?.host === host) + '"' + (cfg.ariaLabel ? ' aria-label="' + esc(cfg.ariaLabel) + '"' : "") + (cfg.disabled ? " disabled" : "") + ">"
    + visual
    + '<span class="dd-label">' + esc(label) + "</span>"
    + countHtml
    + clearHtml
    + '<span class="dd-chev">' + ico("chevron-down") + "</span>"
    + "</button>";
  const btn = host.querySelector(".dd-btn");
  btn.onclick = (e) => {
    e.stopPropagation();
    if (e.target.closest(".dd-clear")) {
      const prev = cfg.value;
      cfg.value = "";
      renderDropdown(host, cfg);
      if (ddState.open?.host === host) closeDropdown(false);
      if (prev !== "") cfg.onChange?.("");
      return;
    }
    openDropdown(host);
  };
  btn.onkeydown = (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === " ") {
      e.preventDefault();
      openDropdown(host);
    }
  };
}

/** Upgrades every .search wrapper with a live clear button and optional "/" shortcut badge. */
function initSearchBoxes() {
  document.querySelectorAll(".search").forEach((wrap) => {
    const input = wrap.querySelector("input");
    if (!input || wrap.dataset.enhanced) return;
    wrap.dataset.enhanced = "1";
    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "search-clear";
    clear.setAttribute("aria-label", tr("Effacer la recherche", "Clear search"));
    clear.innerHTML = ico("x");
    clear.hidden = !input.value;
    wrap.appendChild(clear);
    let kbd = null;
    if (input.id === "cards-q" || input.id === "q") {
      kbd = document.createElement("kbd");
      kbd.className = "search-kbd";
      kbd.textContent = "/";
      kbd.setAttribute("aria-hidden", "true");
      wrap.appendChild(kbd);
    }
    const sync = () => {
      const hasVal = Boolean(input.value);
      clear.hidden = !hasVal;
      wrap.classList.toggle("has-val", hasVal);
      if (kbd) kbd.hidden = hasVal || document.activeElement === input;
    };
    clear.onclick = () => {
      input.value = "";
      sync();
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.focus();
    };
    input.addEventListener("input", sync);
    input.addEventListener("focus", sync);
    input.addEventListener("blur", sync);
    sync();
  });
}
`;
