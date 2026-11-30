// The source HTML exposes every example. Enhance its jump links into keyboard
// tabs only after their panels are available.
for (const group of document.querySelectorAll("[data-tabs]")) {
  const tablist = group.querySelector(".tabs");
  const tabs = [...tablist.querySelectorAll("a")];
  const panels = tabs.map((tab) => document.getElementById(tab.hash.slice(1)));

  function select(index, focus = false) {
    tabs.forEach((tab, position) => {
      const active = position === index;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
      panels[position].hidden = !active;
    });
    if (focus) tabs[index].focus();
  }

  function indexForHash() {
    return tabs.findIndex((tab) => tab.hash === location.hash || "#" + tab.id === location.hash);
  }

  tablist.setAttribute("role", "tablist");
  tabs.forEach((tab, index) => {
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-controls", panels[index].id);
    panels[index].setAttribute("role", "tabpanel");
    panels[index].setAttribute("aria-labelledby", tab.id);
    panels[index].tabIndex = 0;

    tab.addEventListener("click", (event) => {
      // Modified clicks still open a usable link to the requested panel.
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      select(index);
    });
    tab.addEventListener("keydown", (event) => {
      const keys = {
        ArrowLeft: (index + tabs.length - 1) % tabs.length,
        ArrowRight: (index + 1) % tabs.length,
        Home: 0,
        End: tabs.length - 1,
        " ": index,
      };
      if (!Object.hasOwn(keys, event.key)) return;
      event.preventDefault();
      select(keys[event.key], true);
    });
  });

  select(Math.max(indexForHash(), 0));
  window.addEventListener("hashchange", () => {
    const index = indexForHash();
    if (index !== -1) select(index);
  });
}

for (const button of document.querySelectorAll("[data-copy]")) {
  const code = button.closest(".terminal-panel").querySelector("pre code");
  const label = button.textContent;
  let resetTimer;
  button.hidden = false;
  button.addEventListener("click", async () => {
    clearTimeout(resetTimer);
    try {
      await navigator.clipboard.writeText(code.textContent);
      button.textContent = "Copied";
    } catch {
      code.parentElement.focus();
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      button.textContent = "Selected for copying";
    }
    resetTimer = setTimeout(() => {
      button.textContent = label;
    }, 2500);
  });
}
