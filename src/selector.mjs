const defaultEscapeHtml = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

export function filterSelectorItems(items = [], query = '') {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return items;
  return items.filter((item) => {
    const hay = `${item.label ?? ''} ${item.subtitle ?? ''} ${item.searchText ?? ''}`.toLowerCase();
    return hay.includes(q);
  });
}

export function nextSelectorIndex(length, current, key) {
  if (length <= 0) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return length - 1;
  if (key === 'ArrowDown') return current < 0 ? 0 : (current + 1) % length;
  if (key === 'ArrowUp') return current < 0 ? length - 1 : (current - 1 + length) % length;
  return current;
}

export function createCustomSelector({
  container,
  triggerId,
  ariaLabel,
  emptyText = '暂无可选项',
  searchPlaceholder = '搜索名称或 ID…',
  escapeHtml = defaultEscapeHtml,
  onSelect,
  getRowActions,
  getFooterActions,
}) {
  let items = [];
  let selectedId = null;
  let open = false;
  let query = '';
  let highlightedIndex = -1;
  let openMenuForId = null;
  let menuReturnFocus = null;

  container.classList.add('custom-select');
  container.innerHTML = `
    <button id="${escapeHtml(triggerId)}" type="button" class="custom-select-trigger" aria-haspopup="listbox" aria-expanded="false" aria-label="${escapeHtml(ariaLabel)}">
      <span class="custom-select-label">${escapeHtml(emptyText)}</span>
      <svg class="icon custom-select-caret" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>
    </button>
    <div class="custom-select-popover panel" hidden>
      <div class="custom-select-search-wrap">
        <input type="search" class="custom-select-search" placeholder="${escapeHtml(searchPlaceholder)}" aria-label="${escapeHtml(searchPlaceholder)}" autocomplete="off" spellcheck="false" />
      </div>
      <ul class="custom-select-list" role="listbox" aria-label="${escapeHtml(ariaLabel)}"></ul>
      <div class="custom-select-footer" hidden></div>
    </div>
    <div class="custom-select-menu panel" role="menu" hidden></div>
  `;

  const trigger = container.querySelector('.custom-select-trigger');
  const labelEl = container.querySelector('.custom-select-label');
  const popover = container.querySelector('.custom-select-popover');
  const searchInput = container.querySelector('.custom-select-search');
  const listEl = container.querySelector('.custom-select-list');
  const footerEl = container.querySelector('.custom-select-footer');
  const menuEl = container.querySelector('.custom-select-menu');

  function closeMenu() {
    openMenuForId = null;
    menuReturnFocus = null;
    menuEl.hidden = true;
    menuEl.innerHTML = '';
  }

  function closePopover(restoreFocus = false) {
    if (!open && menuEl.hidden) return;
    open = false;
    popover.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    closeMenu();
    if (restoreFocus) trigger.focus();
  }

  function renderTrigger() {
    const selected = items.find((item) => item.id === selectedId);
    const text = selected ? selected.label : emptyText;
    labelEl.textContent = text;
    trigger.title = selected?.subtitle ? `${selected.label} · ${selected.subtitle}` : text;
  }

  function openActionMenu(itemId, anchorEl, clientX, clientY, returnFocus = document.activeElement) {
    const item = items.find((i) => i.id === itemId);
    if (!item) return;
    const actions = getRowActions?.(item) ?? [];
    if (!actions.length) return;
    openMenuForId = itemId;
    menuReturnFocus = returnFocus;
    menuEl.innerHTML = actions
      .map(
        (act, idx) =>
          `<button type="button" class="custom-select-menu-item${act.danger ? ' danger' : ''}" role="menuitem" data-action-idx="${idx}" ${
            act.disabled ? 'disabled' : ''
          }>${escapeHtml(act.label)}</button>`,
      )
      .join('');
    menuEl.hidden = false;

    const containerRect = container.getBoundingClientRect();
    let left = 0;
    let top = trigger.offsetHeight + 4;
    if (typeof clientX === 'number' && typeof clientY === 'number') {
      left = clientX - containerRect.left;
      top = clientY - containerRect.top;
    } else if (anchorEl) {
      const rect = anchorEl.getBoundingClientRect();
      left = rect.right - containerRect.left - 140;
      top = rect.bottom - containerRect.top + 4;
    }
    menuEl.style.left = `${Math.max(0, Math.round(left))}px`;
    menuEl.style.top = `${Math.max(0, Math.round(top))}px`;

    menuEl.querySelectorAll('[data-action-idx]').forEach((btn) => {
      btn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        const act = actions[Number(btn.dataset.actionIdx)];
        closePopover(true);
        await act?.onClick?.(item);
      });
    });
    menuEl.querySelector('[role="menuitem"]:not(:disabled)')?.focus();
  }

  function renderList() {
    const filtered = filterSelectorItems(items, query);
    if (highlightedIndex >= filtered.length) highlightedIndex = filtered.length - 1;
    if (highlightedIndex < 0 && filtered.length > 0) {
      const idx = filtered.findIndex((i) => i.id === selectedId);
      highlightedIndex = idx >= 0 ? idx : 0;
    }

    if (!filtered.length) {
      listEl.innerHTML = `<li class="custom-select-empty">${escapeHtml(items.length ? '无匹配项' : emptyText)}</li>`;
    } else {
      listEl.innerHTML = filtered
        .map((item, idx) => {
          const isSelected = item.id === selectedId;
          const isHighlighted = idx === highlightedIndex;
          const hasActions = (getRowActions?.(item) ?? []).length > 0;
          return `<li class="custom-select-row${isSelected ? ' is-selected' : ''}${isHighlighted ? ' is-highlighted' : ''}" role="option" aria-selected="${String(isSelected)}" data-id="${escapeHtml(item.id)}" data-idx="${idx}">
            <button type="button" class="custom-select-option" tabindex="-1">
              <span class="custom-select-option-main">
                <span class="custom-select-option-title">${escapeHtml(item.label)}</span>
                ${item.badge ? `<span class="custom-select-badge">${escapeHtml(item.badge)}</span>` : ''}
              </span>
              ${item.subtitle ? `<span class="custom-select-option-sub">${escapeHtml(item.subtitle)}</span>` : ''}
            </button>
            ${
              hasActions
                ? `<button type="button" class="custom-select-more" aria-label="${escapeHtml(item.label)} 更多操作" aria-haspopup="menu" tabindex="-1">⋯</button>`
                : ''
            }
          </li>`;
        })
        .join('');
    }

    const footerActions = getFooterActions?.() ?? [];
    if (footerActions.length) {
      footerEl.hidden = false;
      footerEl.innerHTML = footerActions
        .map((act, idx) => `<button type="button" class="custom-select-footer-btn" data-footer-idx="${idx}">${escapeHtml(act.label)}</button>`)
        .join('');
      footerEl.querySelectorAll('[data-footer-idx]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const act = footerActions[Number(btn.dataset.footerIdx)];
          closePopover(false);
          await act?.onClick?.();
        });
      });
    } else {
      footerEl.hidden = true;
      footerEl.innerHTML = '';
    }

    listEl.querySelectorAll('.custom-select-row').forEach((rowEl) => {
      const id = rowEl.dataset.id;
      const optBtn = rowEl.querySelector('.custom-select-option');
      const moreBtn = rowEl.querySelector('.custom-select-more');
      optBtn?.addEventListener('click', async () => {
        closePopover(true);
        await onSelect?.(id);
      });
      moreBtn?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (openMenuForId === id) {
          closeMenu();
        } else {
          openActionMenu(id, moreBtn);
        }
      });
      rowEl.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        openActionMenu(id, rowEl, ev.clientX, ev.clientY);
      });
    });

    const activeRow = listEl.querySelector('.custom-select-row.is-highlighted');
    activeRow?.scrollIntoView({ block: 'nearest' });
  }

  function openPopover() {
    closeMenu();
    open = true;
    query = '';
    searchInput.value = '';
    const idx = items.findIndex((i) => i.id === selectedId);
    highlightedIndex = idx >= 0 ? idx : (items.length ? 0 : -1);
    renderList();
    popover.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    searchInput.focus();
  }

  trigger.addEventListener('click', () => {
    if (open) closePopover(false);
    else openPopover();
  });

  trigger.addEventListener('contextmenu', (ev) => {
    if (!selectedId) return;
    ev.preventDefault();
    openActionMenu(selectedId, trigger, ev.clientX, ev.clientY);
  });

  trigger.addEventListener('keydown', (ev) => {
    if (ev.key === 'ContextMenu' || (ev.shiftKey && ev.key === 'F10')) {
      ev.preventDefault();
      if (selectedId) openActionMenu(selectedId, trigger);
      return;
    }
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      if (!open) openPopover();
    }
  });

  searchInput.addEventListener('input', () => {
    query = searchInput.value;
    highlightedIndex = 0;
    renderList();
  });

  popover.addEventListener('keydown', async (ev) => {
    const filtered = filterSelectorItems(items, query);
    if (ev.key === 'ContextMenu' || (ev.shiftKey && ev.key === 'F10')) {
      ev.preventDefault();
      const target = filtered[highlightedIndex];
      const row = listEl.querySelector('.custom-select-row.is-highlighted');
      if (target) openActionMenu(target.id, row, undefined, undefined, searchInput);
      return;
    }
    if (ev.key === 'Escape') {
      ev.preventDefault();
      closePopover(true);
      return;
    }
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp' || ev.key === 'Home' || ev.key === 'End') {
      if (ev.target === searchInput && (ev.key === 'Home' || ev.key === 'End')) return;
      ev.preventDefault();
      highlightedIndex = nextSelectorIndex(filtered.length, highlightedIndex, ev.key);
      renderList();
      return;
    }
    if (ev.key === 'Enter' && ev.target === searchInput) {
      ev.preventDefault();
      const target = filtered[highlightedIndex];
      if (target) {
        closePopover(true);
        await onSelect?.(target.id);
      }
    }
  });

  menuEl.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      const previous = menuReturnFocus;
      closeMenu();
      (previous?.isConnected && previous !== document.body ? previous : open ? searchInput : trigger).focus();
      return;
    }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(ev.key)) {
      ev.preventDefault();
      const buttons = [...menuEl.querySelectorAll('[role="menuitem"]:not(:disabled)')];
      buttons[nextSelectorIndex(buttons.length, buttons.indexOf(document.activeElement), ev.key)]?.focus();
    }
  });

  document.addEventListener('click', (ev) => {
    if (!container.contains(ev.target)) closePopover(false);
  });

  return {
    setItems(nextItems, nextSelectedId) {
      items = Array.isArray(nextItems) ? nextItems : [];
      selectedId = nextSelectedId ?? null;
      renderTrigger();
      if (open) renderList();
    },
    setDisabled(disabled) {
      trigger.disabled = Boolean(disabled);
    },
    close() {
      closePopover(false);
    },
    focus() {
      trigger.focus();
    },
  };
}
