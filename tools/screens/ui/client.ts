// What the page does once open. Written into it as text (rooftop-screens.ts), so it takes nothing but its arguments.
import type { keeps as Keeps, plain as Plain } from "./filter";

export function client(keeps: typeof Keeps, plain: typeof Plain, sums: Record<string, number>): void {
  const $ = <T extends Element = HTMLElement>(what: string, from: ParentNode = document): T => from.querySelector<T>(what)!;
  const all = <T extends Element = HTMLElement>(what: string, from: ParentNode = document): T[] => [...from.querySelectorAll<T>(what)];
  const several = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : /ch$/.test(word) ? "es" : "s"}`;

  const screens = $("#screens"), find = $<HTMLInputElement>("#find"), every = $<HTMLInputElement>("#every");
  const boxes = all<HTMLInputElement>("[data-tick]"), lots = all(".lot"), count = $("#count");
  const cards = all(".card").map((el) => ({ el, id: el.dataset.id!, on: el.dataset.on!.split(" "), find: el.dataset.find!, lacks: el.dataset.on!.split(" ").length < boxes.length, row: $(`#list a[data-id="${el.dataset.id}"]`), shots: all("figure", el) }));
  const full = $("#all"), partial = $("#holes"), groups = all("#list section").map((el) => ({ el, head: $("h2 button", el), rows: $("div", el) }));
  let shown = cards, holes = false;

  /** The count beside the title: the number alone, said in full to a screen reader. */
  const tell = (n: number, word: string): void => { count.textContent = String(n); count.setAttribute("aria-label", several(n, word)); };
  const unfold = (g: (typeof groups)[number], to: boolean): void => { g.head.setAttribute("aria-expanded", String(to)); g.rows.hidden = !to; };

  const ticked = (): string[] => boxes.filter((b) => b.checked).map((b) => b.dataset.tick!);

  /** Pictures side by side are one height, the one that fills the width. */
  const size = (): void => {
    const on = ticked(), style = getComputedStyle(screens), width = screens.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    if (!on.length || width <= 0) return;
    const wide = on.reduce((sum, p) => sum + sums[p]!, 0), columns = Math.max(1, Math.round(width / (wide * (wide < 1 ? 440 : 340))));
    const room = (width - 16 * (columns - 1)) / columns - 34 - 12 * (on.length - 1);
    screens.style.setProperty("--h", `${Math.floor(room / wide)}px`);
  };

  /** The screen being looked at, lit in the list and among the pictures. */
  let chosen = false;
  const light = (id: string | undefined): void => {
    for (const c of cards) {
      c.el.classList.toggle("at", chosen && c.id === id);
      if (c.id !== id) c.row.removeAttribute("aria-current");
      else if (!c.row.hasAttribute("aria-current")) { c.row.setAttribute("aria-current", "true"); c.row.scrollIntoView({ block: "nearest" }); }
    }
  };
  const follow = (): void => {
    if (chosen || screens.hidden) return;
    const top = screens.getBoundingClientRect().top + 60;
    light(shown.find((c) => c.el.getBoundingClientRect().bottom > top)?.id);
  };
  const reach = (id: string): void => {
    const card = shown.find((c) => c.id === id);
    if (!card) return;
    chosen = true;
    light(id);
    card.el.scrollIntoView({ block: "start" });
    history.replaceState(null, "", `#${id}`);
  };
  const free = (): void => { if (chosen) { chosen = false; history.replaceState(null, "", location.pathname); follow(); } };

  const paint = (): void => {
    const on = ticked(), words = plain(find.value).split(/\s+/).filter(Boolean);
    shown = cards.filter((c) => keeps(c, on, words, holes));
    let pictures = 0;
    for (const c of cards) {
      c.el.hidden = c.row.hidden = !shown.includes(c);
      for (const f of c.shots) { f.hidden = !on.includes(f.dataset.app!); if (!c.el.hidden && !f.hidden) pictures++; }
      for (const m of all("[data-app]", c.row)) m.classList.toggle("off", !on.includes(m.dataset.app!));
    }
    for (const m of all("#list .cols [data-app]")) m.classList.toggle("off", !on.includes(m.dataset.app!));
    for (const g of groups) { const n = all("a:not([hidden])", g.el).length; g.el.hidden = !n; $(".num", g.head).textContent = String(n); }
    const some = (p: string[], only = holes): string => String(cards.filter((c) => keeps(c, p, words, only)).length);
    $(".num", full).textContent = some(on, false);
    $(".num", partial).textContent = some(on, true);
    full.setAttribute("aria-pressed", String(!holes));
    partial.setAttribute("aria-pressed", String(holes));
    for (const b of boxes) $(".num", b.parentElement!).textContent = some([b.dataset.tick!]);
    $(".num", every.parentElement!).textContent = some(boxes.map((b) => b.dataset.tick!));
    every.checked = on.length === boxes.length;
    every.indeterminate = on.length > 0 && !every.checked;
    tell(shown.length, "screen");
    $("#pictures").textContent = several(pictures, "screenshot");
    $("#empty").hidden = $("#list .none").hidden = shown.length > 0;
    $("#empty p").textContent = !on.length ? "No platform is checked." : words.length ? `No matching screens for “${find.value.trim()}”.` : "No matching screens.";
    $("#tickall").hidden = on.length === boxes.length;
    $("#clear").hidden = !words.length;
    size();
    if (chosen && !shown.some((c) => c.el.classList.contains("at"))) free();
    follow();
  };
  /** Other boxes, other places on the page: the screen being looked at stays in sight. */
  const change = (): void => {
    const seen = screens.scrollTop > 0 ? cards.find((c) => c.row.hasAttribute("aria-current")) : undefined;
    paint();
    if (seen && !seen.el.hidden) seen.el.scrollIntoView({ block: "start", behavior: "instant" });
  };
  const tick = (to: boolean): void => { for (const b of boxes) b.checked = to; change(); };

  /** The screens, or one batch of the past in their place. */
  const open = (id: string | null): void => {
    const lot = lots.find((l) => l.id === id) ?? null;
    for (const l of lots) l.hidden = l !== lot;
    for (const el of all("[data-in=screens]")) el.hidden = !!lot;
    for (const el of all("[data-in=lots]")) el.hidden = !lot;
    for (const b of all("[data-lot]")) b.setAttribute("aria-current", String(b.dataset.lot === id));
    history.replaceState(null, "", lot ? `#${lot.id}` : location.pathname);
    if (lot) tell(lots.length, "batch");
    else { chosen = false; paint(); }
  };

  for (const b of boxes) b.onchange = change;
  every.onchange = () => tick(every.checked);
  for (const g of groups) g.head.onclick = () => unfold(g, !!g.rows.hidden);
  full.onclick = () => { holes = false; change(); };
  partial.onclick = () => { holes = true; change(); };
  // What is searched for is never left inside a folded group.
  find.oninput = () => { for (const g of groups) unfold(g, true); chosen = false; paint(); screens.scrollTo({ top: 0, behavior: "instant" }); };
  $("#tickall").onclick = () => tick(true);
  $("#clear").onclick = () => { find.value = ""; paint(); find.focus(); };
  for (const c of cards) c.row.onclick = (e) => { e.preventDefault(); reach(c.id); };
  const toLots = document.querySelector<HTMLElement>("#tolots");
  if (toLots && lots.length) toLots.onclick = () => open(lots.at(-1)!.id);
  const toScreens = document.querySelector<HTMLElement>("#toscreens");
  if (toScreens) toScreens.onclick = () => open(null);
  for (const b of all("[data-lot]")) b.onclick = () => open(b.dataset.lot!);
  for (const l of lots) {
    const tabs = all("[data-app-tab]", l);
    const show = (id: string): void => {
      for (const b of tabs) b.setAttribute("aria-pressed", String(b.dataset.appTab === id));
      for (const a of all("[data-lot-app]", l)) a.hidden = a.dataset.lotApp !== id;
      $(".scroll", l).scrollTop = 0;
    };
    for (const b of tabs) b.onclick = () => show(b.dataset.appTab!);
    show(tabs[0]!.dataset.appTab!);
  }
  // Going to a screen scrolls too: only a hand on the pictures gives the list back to the scroll.
  screens.onscroll = follow;
  screens.addEventListener("wheel", free, { passive: true });
  screens.addEventListener("touchmove", free, { passive: true });
  screens.addEventListener("pointerdown", (e) => { if (e.target === screens) free(); });
  screens.addEventListener("keydown", (e) => { if (/^(Arrow|Page|Home|End)/.test(e.key)) free(); });
  new ResizeObserver(() => { size(); if (chosen) $(".card.at").scrollIntoView({ block: "start", behavior: "instant" }); else follow(); }).observe(screens);

  const big = $<HTMLDialogElement>("#big"), image = $<HTMLImageElement>("img", big);
  let row: HTMLImageElement[] = [], at = 0;
  const look = (to: number): void => {
    at = (to + row.length) % row.length;
    image.src = row[at]!.src;
    image.alt = row[at]!.alt;
    $("p", big).textContent = `${row[at]!.alt} (${at + 1}/${row.length})`;
  };
  $("main").addEventListener("click", (e) => {
    const shot = (e.target as Element).closest(".shot");
    if (!shot) return;
    row = all<HTMLImageElement>(".shot img").filter((i) => i.checkVisibility());
    look(row.indexOf($<HTMLImageElement>("img", shot)));
    big.showModal();
  });
  big.onclick = (e) => {
    const b = (e.target as Element).closest("button");
    if (b?.matches(".prev")) look(at - 1);
    else if (b?.matches(".next")) look(at + 1);
    else if (e.target !== image) big.close();
  };
  big.onkeydown = (e) => { if (e.key === "ArrowRight") look(at + 1); else if (e.key === "ArrowLeft") look(at - 1); else return; e.preventDefault(); };

  const asked = location.hash.slice(1);
  open(asked === "lot" ? (lots.at(-1)?.id ?? null) : asked);
  if (screens.hidden) return;
  reach(asked);
  void document.fonts.ready.then(() => { if (chosen) $(".card.at").scrollIntoView({ block: "start", behavior: "instant" }); });
}
