// Lightweight virtualized list controller for long lists (e.g. watch queue).
// Supports O(1) active-row updates without rebuilding DOM, windowed rendering
// with overscan spacers, scroll/focus preservation, and keyboard navigation.

export const DEFAULT_VIRTUAL_THRESHOLD = 40;
export const DEFAULT_ITEM_HEIGHT = 64;
export const DEFAULT_OVERSCAN = 6;
const DEFAULT_VIEWPORT_HEIGHT = 360;

export class VirtualListController {
  constructor(options = {}) {
    this.threshold = options.threshold ?? DEFAULT_VIRTUAL_THRESHOLD;
    this.itemHeight = options.itemHeight ?? DEFAULT_ITEM_HEIGHT;
    this.overscan = options.overscan ?? DEFAULT_OVERSCAN;
    this.rowSelector = options.rowSelector || "[data-virtual-idx]";
    this.idxAttr = options.idxAttr || "data-virtual-idx";
    this.onActivate = options.onActivate || null;
    this.onRemove = options.onRemove || null;

    this.container = null;
    this.items = [];
    this.activeIndex = -1;
    this.focusedIndex = -1;
    this.structureKey = "";
    this.renderItem = null;
    this.updateRowActive = null;

    this._renderedStart = -1;
    this._renderedEnd = -1;
    this._rafId = null;
    this._onScroll = this._handleScroll.bind(this);
    this._onKeyDown = this._handleKeyDown.bind(this);
    this._onFocusIn = this._handleFocusIn.bind(this);
  }

  attach(container) {
    if (this.container === container) return;
    this.detach();
    this.container = container;
    if (!container) return;
    container.addEventListener("scroll", this._onScroll, { passive: true });
    container.addEventListener("keydown", this._onKeyDown);
    container.addEventListener("focusin", this._onFocusIn);
    if (typeof container.setAttribute === "function") {
      if (!container.getAttribute?.("role")) container.setAttribute("role", "listbox");
    }
  }

  detach() {
    if (this._rafId != null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    if (this.container) {
      this.container.removeEventListener("scroll", this._onScroll);
      this.container.removeEventListener("keydown", this._onKeyDown);
      this.container.removeEventListener("focusin", this._onFocusIn);
    }
    this.container = null;
    this._renderedStart = -1;
    this._renderedEnd = -1;
    this.structureKey = "";
  }

  isVirtualized() {
    return this.items.length > this.threshold;
  }

  getRenderedRange() {
    return { start: this._renderedStart, end: this._renderedEnd };
  }

  _viewportHeight() {
    const h = Number(this.container?.clientHeight || 0);
    return h > 0 ? h : DEFAULT_VIEWPORT_HEIGHT;
  }

  _computeWindow() {
    const len = this.items.length;
    if (len === 0) return { start: 0, end: 0 };
    if (!this.isVirtualized()) return { start: 0, end: len };
    const scrollTop = Math.max(0, Number(this.container?.scrollTop || 0));
    const viewH = this._viewportHeight();
    const rawStart = Math.floor(scrollTop / this.itemHeight);
    const visibleCount = Math.max(1, Math.ceil(viewH / this.itemHeight));
    const start = Math.max(0, rawStart - this.overscan);
    const end = Math.min(len, rawStart + visibleCount + this.overscan);
    return { start, end };
  }

  update({ container, items, activeIndex, structureKey, renderItem, updateRowActive, scrollToActive = true }) {
    if (!container) return;
    const sameContainer = this.container === container;
    if (!sameContainer) this.attach(container);

    const prevIndex = this.activeIndex;
    const prevKey = this.structureKey;
    const prevLen = this.items.length;

    this.items = Array.isArray(items) ? items : [];
    this.activeIndex = Number.isInteger(activeIndex) ? activeIndex : -1;
    this.renderItem = renderItem;
    this.updateRowActive = updateRowActive || null;

    if (this.focusedIndex >= this.items.length) {
      this.focusedIndex = this.items.length - 1;
    }

    // Fast path: same container and identical structure -> patch only prev & next active rows.
    if (sameContainer && prevKey === structureKey && prevLen === this.items.length && this._renderedStart >= 0) {
      if (prevIndex !== this.activeIndex) {
        this._patchActiveRow(prevIndex, false);
        this._patchActiveRow(this.activeIndex, true);
        if (scrollToActive && this.activeIndex >= 0) {
          this.scrollToIndex(this.activeIndex, "nearest");
        }
      }
      return;
    }

    this.structureKey = structureKey;
    const focusInfo = this._captureFocus();

    // Clamp scrollTop to valid range when list shrinks (e.g. Party item removal).
    if (this.isVirtualized() && this.container) {
      const maxScroll = Math.max(0, this.items.length * this.itemHeight - this._viewportHeight());
      if (this.container.scrollTop > maxScroll) {
        this.container.scrollTop = maxScroll;
      }
    }

    this._renderWindow(true);

    if (scrollToActive && this.activeIndex >= 0 && prevIndex !== this.activeIndex) {
      this.scrollToIndex(this.activeIndex, "nearest");
    }

    this._restoreFocus(focusInfo);
  }

  _findRow(idx) {
    if (!this.container || idx < 0) return null;
    if (typeof this.container.querySelector === "function") {
      return this.container.querySelector(`[${this.idxAttr}="${idx}"]`);
    }
    return null;
  }

  _patchActiveRow(idx, isActive) {
    if (idx < 0 || idx >= this.items.length) return;
    const row = this._findRow(idx);
    if (!row) return;
    if (this.updateRowActive) {
      this.updateRowActive(row, idx, isActive);
    } else {
      row.classList?.toggle("active", isActive);
      row.setAttribute?.("aria-selected", isActive ? "true" : "false");
    }
    if (this.focusedIndex < 0) {
      row.setAttribute?.("tabindex", isActive ? "0" : "-1");
    }
  }

  _renderWindow(force = false) {
    if (!this.container || !this.renderItem) return;
    const len = this.items.length;
    const { start, end } = this._computeWindow();
    if (!force && start === this._renderedStart && end === this._renderedEnd) return;

    this._renderedStart = start;
    this._renderedEnd = end;

    if (len === 0) {
      this.container.innerHTML = "";
      return;
    }

    const focusTargetIdx = this.focusedIndex >= 0
      ? this.focusedIndex
      : (this.activeIndex >= 0 ? this.activeIndex : 0);

    const parts = [];
    if (this.isVirtualized() && start > 0) {
      parts.push(`<div class="virtual-spacer virtual-spacer--top" style="height:${start * this.itemHeight}px" aria-hidden="true"></div>`);
    }
    for (let i = start; i < end; i++) {
      const isActive = i === this.activeIndex;
      const tabIndex = i === focusTargetIdx ? 0 : -1;
      parts.push(this.renderItem(this.items[i], i, { isActive, tabIndex }));
    }
    if (this.isVirtualized() && end < len) {
      parts.push(`<div class="virtual-spacer virtual-spacer--bottom" style="height:${(len - end) * this.itemHeight}px" aria-hidden="true"></div>`);
    }
    this.container.innerHTML = parts.join("");

    // Measure actual row height once in a real browser if available.
    if (this.isVirtualized() && typeof this.container.querySelector === "function") {
      const sample = this.container.querySelector(this.rowSelector);
      const measured = Number(sample?.offsetHeight || 0);
      if (measured >= 32 && measured <= 160 && Math.abs(measured - this.itemHeight) > 4) {
        this.itemHeight = measured;
      }
    }
  }

  scrollToIndex(idx, align = "nearest") {
    if (!this.container || idx < 0 || idx >= this.items.length) return;
    if (!this.isVirtualized()) {
      const row = this._findRow(idx);
      if (row && typeof row.scrollIntoView === "function") {
        row.scrollIntoView({ block: align });
      }
      return;
    }

    const itemTop = idx * this.itemHeight;
    const itemBottom = itemTop + this.itemHeight;
    const scrollTop = Math.max(0, Number(this.container.scrollTop || 0));
    const viewH = this._viewportHeight();
    const viewBottom = scrollTop + viewH;

    let nextScroll = scrollTop;
    if (align === "start") {
      nextScroll = itemTop;
    } else if (align === "center") {
      nextScroll = Math.max(0, itemTop - (viewH - this.itemHeight) / 2);
    } else {
      // nearest
      if (itemTop < scrollTop) {
        nextScroll = itemTop;
      } else if (itemBottom > viewBottom) {
        nextScroll = Math.max(0, itemBottom - viewH);
      }
    }

    if (nextScroll !== scrollTop) {
      this.container.scrollTop = nextScroll;
      this._renderWindow(false);
    } else if (idx < this._renderedStart || idx >= this._renderedEnd) {
      this._renderWindow(true);
    }
  }

  focusIndex(idx) {
    if (!this.container || this.items.length === 0) return;
    const clamped = Math.max(0, Math.min(this.items.length - 1, idx));
    const prevFocused = this.focusedIndex;
    this.focusedIndex = clamped;

    if (prevFocused >= 0 && prevFocused !== clamped) {
      const prevRow = this._findRow(prevFocused);
      prevRow?.setAttribute?.("tabindex", "-1");
    }

    this.scrollToIndex(clamped, "nearest");
    const row = this._findRow(clamped);
    if (row) {
      row.setAttribute?.("tabindex", "0");
      row.focus?.({ preventScroll: true });
    }
  }

  _captureFocus() {
    if (typeof document === "undefined" || !this.container) return null;
    const active = document.activeElement;
    if (!active) return null;
    if (typeof this.container.contains === "function" && !this.container.contains(active)) return null;
    const row = typeof active.closest === "function" ? active.closest(this.rowSelector) : null;
    if (!row) return null;
    const idx = Number(row.getAttribute?.(this.idxAttr));
    if (!Number.isInteger(idx)) return null;
    const isRemoveBtn = Boolean(active.hasAttribute?.("data-party-remove-idx"));
    return { idx, isRemoveBtn };
  }

  _restoreFocus(focusInfo) {
    if (!focusInfo || this.items.length === 0) return;
    const targetIdx = Math.max(0, Math.min(this.items.length - 1, focusInfo.idx));
    this.focusedIndex = targetIdx;
    const row = this._findRow(targetIdx);
    if (!row) return;
    if (focusInfo.isRemoveBtn && typeof row.querySelector === "function") {
      const btn = row.querySelector("[data-party-remove-idx]");
      if (btn) {
        btn.focus?.({ preventScroll: true });
        return;
      }
    }
    row.setAttribute?.("tabindex", "0");
    row.focus?.({ preventScroll: true });
  }

  _handleFocusIn(ev) {
    const row = ev.target?.closest?.(this.rowSelector);
    if (!row) return;
    const idx = Number(row.getAttribute?.(this.idxAttr));
    if (!Number.isInteger(idx)) return;
    if (this.focusedIndex >= 0 && this.focusedIndex !== idx) {
      const prevRow = this._findRow(this.focusedIndex);
      prevRow?.setAttribute?.("tabindex", "-1");
    }
    this.focusedIndex = idx;
    row.setAttribute?.("tabindex", "0");
  }

  _handleScroll() {
    if (!this.isVirtualized()) return;
    if (typeof requestAnimationFrame === "function") {
      if (this._rafId != null) return;
      this._rafId = requestAnimationFrame(() => {
        this._rafId = null;
        this._renderWindow(false);
      });
    } else {
      this._renderWindow(false);
    }
  }

  _handleKeyDown(ev) {
    if (!this.items.length) return;
    const row = ev.target?.closest?.(this.rowSelector);
    const currentIdx = row ? Number(row.getAttribute?.(this.idxAttr)) : (this.focusedIndex >= 0 ? this.focusedIndex : this.activeIndex);
    const idx = Number.isInteger(currentIdx) && currentIdx >= 0 ? currentIdx : 0;
    const pageStep = Math.max(1, Math.floor(this._viewportHeight() / this.itemHeight));

    switch (ev.key) {
      case "ArrowDown":
        ev.preventDefault();
        ev.stopPropagation();
        this.focusIndex(idx + 1);
        break;
      case "ArrowUp":
        ev.preventDefault();
        ev.stopPropagation();
        this.focusIndex(idx - 1);
        break;
      case "Home":
        ev.preventDefault();
        ev.stopPropagation();
        this.focusIndex(0);
        break;
      case "End":
        ev.preventDefault();
        ev.stopPropagation();
        this.focusIndex(this.items.length - 1);
        break;
      case "PageDown":
        ev.preventDefault();
        ev.stopPropagation();
        this.focusIndex(idx + pageStep);
        break;
      case "PageUp":
        ev.preventDefault();
        ev.stopPropagation();
        this.focusIndex(idx - pageStep);
        break;
      case "Enter":
      case " ":
        // Don't hijack Space/Enter if focus is on an inner button (like remove).
        if (ev.target && ev.target !== row && ev.target.tagName === "BUTTON") return;
        ev.preventDefault();
        ev.stopPropagation();
        this.onActivate?.(idx);
        break;
      case "Delete":
      case "Backspace":
        if (this.onRemove) {
          ev.preventDefault();
          ev.stopPropagation();
          this.onRemove(idx);
        }
        break;
      default:
        break;
    }
  }
}
