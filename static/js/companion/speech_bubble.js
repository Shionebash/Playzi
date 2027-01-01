// Reusable mouth-anchored speech bubble controller for Playzi Companion views.
// Pure layout helper is exported separately for DOM-free Node unit tests.

export function computeMouthBubbleLayout({
  stageW = 300,
  stageH = 300,
  anchorX = 150,
  anchorY = 120,
  headTopY = null,
  headHalfW = null,
  bubbleW = 200,
  bubbleH = 68,
  margin = 10,
  safeTop = 10,
  offsetX = 18,
  offsetY = 14,
} = {}) {
  const sw = Math.max(80, Number(stageW) || 300);
  const sh = Math.max(80, Number(stageH) || 300);
  const bw = Math.max(96, Math.min(sw - margin * 2, Number(bubbleW) || 200));
  const bh = Math.max(36, Math.min(sh - margin * 2, Number(bubbleH) || 68));
  const ax = Math.max(0, Math.min(sw, Number(anchorX) || sw * 0.5));
  const ay = Math.max(0, Math.min(sh, Number(anchorY) || sh * 0.4));
  const headY = Number.isFinite(Number(headTopY))
    ? Math.max(0, Math.min(sh, Number(headTopY)))
    : Math.max(0, ay - sh * 0.14);
  const topSafe = Math.max(margin, Number(safeTop) || margin);
  const halfHead = Number.isFinite(Number(headHalfW))
    ? Math.max(20, Number(headHalfW))
    : Math.min(sw * 0.18, 44);

  const maxLeft = Math.max(margin, sw - bw - margin);
  const maxTop = Math.max(topSafe, sh - bh - margin);
  const tailGap = Math.max(12, Math.min(18, Number(offsetY) || 14));
  const idealTop = headY - bh - tailGap;
  const hasTopRoom = idealTop >= topSafe;

  const clearRight = sw - (ax + halfHead) - margin;
  const clearLeft = (ax - halfHead) - margin;
  const canPlaceRight = clearRight >= bw + offsetX;
  const canPlaceLeft = clearLeft >= bw + offsetX;

  let side = "top";
  let left = ax - bw * 0.54;
  let top = idealTop;
  let tailX = ax;
  let tailY = top + bh;
  let tipX = ax;
  let tipY = headY;

  const belowFace = Math.max(ay + 22, headY + 2 * halfHead + 14);
  if (!hasTopRoom && !canPlaceRight && !canPlaceLeft && (belowFace <= maxTop || maxTop >= headY + halfHead)) {
    side = "bottom";
    left = Math.max(margin, Math.min(maxLeft, ax - bw * 0.5));
    top = Math.max(topSafe, Math.min(belowFace, maxTop));
    tailX = Math.max(left + 20, Math.min(left + bw - 20, ax));
    tailY = top;
    tipX = tailX;
    tipY = Math.max(margin, top - 12);
  } else if (hasTopRoom || (!canPlaceRight && !canPlaceLeft)) {
    side = "top";
    left = Math.max(margin, Math.min(maxLeft, ax - bw * 0.54));
    top = Math.max(topSafe, Math.min(maxTop, idealTop));
    const preferredTailX = ax >= left + bw * 0.35
      ? left + Math.min(Math.max(26, bw * 0.28), bw - 26)
      : ax;
    tailX = Math.max(left + 22, Math.min(left + bw - 22, preferredTailX));
    tailY = top + bh;
    tipX = Math.max(tailX - 10, Math.min(tailX + 26, ax));
    tipY = Math.min(sh - margin, Math.max(tailY + 11, Math.min(tailY + 18, headY + 4)));
  } else if (canPlaceRight && clearRight >= clearLeft) {
    side = "right";
    left = Math.max(margin, Math.min(maxLeft, ax + halfHead + offsetX));
    top = Math.max(topSafe, Math.min(maxTop, headY));
    tailX = left;
    tailY = Math.max(top + 16, Math.min(top + bh - 16, headY + 24));
    tipX = ax + halfHead * 0.55;
    tipY = Math.min(sh - margin, headY + 28);
  } else {
    side = "left";
    left = Math.max(margin, Math.min(maxLeft, ax - halfHead - offsetX - bw));
    top = Math.max(topSafe, Math.min(maxTop, headY));
    tailX = left + bw;
    tailY = Math.max(top + 16, Math.min(top + bh - 16, headY + 24));
    tipX = ax - halfHead * 0.55;
    tipY = Math.min(sh - margin, headY + 28);
  }

  return {
    left: Math.round(left),
    top: Math.round(top),
    width: Math.round(bw),
    side,
    tailX: Math.round(tailX),
    tailY: Math.round(tailY),
    tipX: Math.round(tipX),
    tipY: Math.round(tipY),
  };
}

function _buildTailPaths(layout) {
  const { side, tailX, tailY, tipX, tipY } = layout;
  const dx = tipX - tailX;
  const dy = tipY - tailY;
  const dist = Math.hypot(dx, dy);
  if (dist < 4) return { fill: "", stroke: "" };

  if (side === "bottom") {
    const reachY = Math.max(10, Math.min(18, dy < 0 ? -dy : 14));
    const endY = tailY - reachY;
    const leftX = tailX - 8;
    const rightX = tailX + 8;
    const baseY = tailY + 0.5;
    const innerY = tailY + 2;
    const ctrlLeftX = tailX - 3;
    const ctrlLeftY = tailY - reachY * 0.55;
    const ctrlRightX = tailX + 3;
    const ctrlRightY = tailY - reachY * 0.55;
    const fill = `M ${leftX} ${innerY} L ${leftX} ${baseY} Q ${ctrlLeftX} ${ctrlLeftY} ${tipX} ${endY} Q ${ctrlRightX} ${ctrlRightY} ${rightX} ${baseY} L ${rightX} ${innerY} Z`;
    const stroke = `M ${leftX} ${baseY} Q ${ctrlLeftX} ${ctrlLeftY} ${tipX} ${endY} Q ${ctrlRightX} ${ctrlRightY} ${rightX} ${baseY}`;
    return { fill, stroke };
  }
  if (side === "top") {
    const reachY = Math.max(10, Math.min(18, dy > 0 ? dy : 14));
    const leanX = Math.max(-10, Math.min(18, dx * 0.55));
    const endX = tailX + leanX;
    const endY = tailY + reachY;
    const leftX = tailX - 8;
    const rightX = tailX + 8;
    const baseY = tailY - 0.5;
    const innerY = tailY - 2;
    const ctrlLeftX = tailX - 2 + leanX * 0.35;
    const ctrlLeftY = tailY + reachY * 0.58;
    const ctrlRightX = tailX + 9 + leanX * 0.25;
    const ctrlRightY = tailY + reachY * 0.42;
    return {
      fill: `M ${leftX} ${innerY} L ${leftX} ${baseY} Q ${ctrlLeftX} ${ctrlLeftY} ${endX} ${endY} Q ${ctrlRightX} ${ctrlRightY} ${rightX} ${baseY} L ${rightX} ${innerY} Z`,
      stroke: `M ${leftX} ${baseY} Q ${ctrlLeftX} ${ctrlLeftY} ${endX} ${endY} Q ${ctrlRightX} ${ctrlRightY} ${rightX} ${baseY}`,
    };
  }

  const maxReach = 24;
  const reach = Math.min(dist, maxReach);
  const ux = dx / dist;
  const uy = dy / dist;
  const endX = tailX + ux * reach;
  const endY = tailY + uy * reach;
  const dir = side === "right" ? 1 : -1;
  const baseX = tailX + dir * 0.5;
  const innerX = tailX + dir * 2;
  const p1y = tailY - 7;
  const p2y = tailY + 7;
  const c1x = tailX + ux * reach * 0.45;
  const c1y = tailY - 2 + uy * reach * 0.3;
  const c2x = tailX + ux * reach * 0.45;
  const c2y = tailY + 4 + uy * reach * 0.3;
  return {
    fill: `M ${innerX} ${p1y} L ${baseX} ${p1y} Q ${c1x} ${c1y} ${endX} ${endY} Q ${c2x} ${c2y} ${baseX} ${p2y} L ${innerX} ${p2y} Z`,
    stroke: `M ${baseX} ${p1y} Q ${c1x} ${c1y} ${endX} ${endY} Q ${c2x} ${c2y} ${baseX} ${p2y}`,
  };
}

export function createMouthSpeechBubble(
  containerEl,
  {
    getAnchor = null,
    onChipClick = null,
    onHide = null,
    existingEl = null,
    compact = false,
    safeTop = 10,
  } = {},
) {
  if (
    !containerEl
    || typeof document === "undefined"
    || typeof containerEl.getBoundingClientRect !== "function"
    || (existingEl && typeof existingEl.querySelector !== "function")
  ) {
    return {
      show() {},
      setSpeaking() {},
      reposition() {},
      hide() {},
      destroy() {},
    };
  }

  let visible = false;
  let speaking = false;
  let hovered = false;
  let hideTimer = null;
  let rafId = 0;
  let destroyed = false;

  const bubbleEl = existingEl || document.createElement("div");
  bubbleEl.classList.add("pz-mouth-bubble");
  bubbleEl.classList.toggle("pz-mouth-bubble--compact", Boolean(compact));
  bubbleEl.setAttribute("role", "status");
  bubbleEl.setAttribute("aria-live", "polite");
  bubbleEl.setAttribute("data-no-drag", "");
  bubbleEl.hidden = true;

  let emojiEl = bubbleEl.querySelector(".pz-mouth-bubble-emoji");
  let textEl = bubbleEl.querySelector(".pz-mouth-bubble-text");
  let chipsEl = bubbleEl.querySelector(".pz-mouth-bubble-chips");
  let closeBtn = bubbleEl.querySelector(".pz-mouth-bubble-close");

  if (!textEl) {
    bubbleEl.innerHTML = `
      <span class="pz-mouth-bubble-emoji" aria-hidden="true"></span>
      <div class="pz-mouth-bubble-body">
        <div class="pz-mouth-bubble-text"></div>
        <div class="pz-mouth-bubble-chips" hidden></div>
      </div>
      <button type="button" class="pz-mouth-bubble-close" title="Cerrar mensaje" aria-label="Cerrar mensaje">×</button>
    `;
    emojiEl = bubbleEl.querySelector(".pz-mouth-bubble-emoji");
    textEl = bubbleEl.querySelector(".pz-mouth-bubble-text");
    chipsEl = bubbleEl.querySelector(".pz-mouth-bubble-chips");
    closeBtn = bubbleEl.querySelector(".pz-mouth-bubble-close");
  }

  if (!bubbleEl.parentElement) {
    containerEl.appendChild(bubbleEl);
  }

  const svgNS = "http://www.w3.org/2000/svg";
  const tailSvg = document.createElementNS(svgNS, "svg");
  tailSvg.setAttribute("class", "pz-mouth-bubble-tail");
  tailSvg.setAttribute("aria-hidden", "true");
  tailSvg.hidden = true;
  const tailFillPath = document.createElementNS(svgNS, "path");
  tailFillPath.setAttribute("class", "pz-mouth-bubble-tail-fill");
  const tailStrokePath = document.createElementNS(svgNS, "path");
  tailStrokePath.setAttribute("class", "pz-mouth-bubble-tail-stroke");
  tailSvg.appendChild(tailFillPath);
  tailSvg.appendChild(tailStrokePath);
  containerEl.appendChild(tailSvg);

  const clearHideTimer = () => {
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
  };

  const stopTracking = () => {
    if (rafId && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };

  const reposition = () => {
    if (destroyed || !visible) return;
    const rect = containerEl.getBoundingClientRect();
    const stageW = Math.max(80, rect.width || containerEl.clientWidth || 300);
    const stageH = Math.max(80, rect.height || containerEl.clientHeight || 300);
    const rawAnchor = typeof getAnchor === "function" ? getAnchor() : null;
    const anchorX = Number.isFinite(rawAnchor?.x) ? rawAnchor.x : stageW * 0.5;
    const anchorY = Number.isFinite(rawAnchor?.y) ? rawAnchor.y : stageH * 0.34;
    const bRect = bubbleEl.getBoundingClientRect();
    const bubbleW = Math.max(110, bRect.width || bubbleEl.offsetWidth || (compact ? 172 : 212));
    const bubbleH = Math.max(38, bRect.height || bubbleEl.offsetHeight || 62);

    const layout = computeMouthBubbleLayout({
      stageW,
      stageH,
      anchorX,
      anchorY,
      headTopY: rawAnchor?.headTopY,
      headHalfW: rawAnchor?.headHalfW,
      bubbleW,
      bubbleH,
      margin: compact ? 8 : 10,
      safeTop: Math.max(compact ? 8 : 10, Number(safeTop) || 10),
      offsetX: compact ? 14 : 18,
      offsetY: compact ? 12 : 14,
    });

    bubbleEl.style.left = `${layout.left}px`;
    bubbleEl.style.top = `${layout.top}px`;
    bubbleEl.dataset.side = layout.side;

    const paths = _buildTailPaths(layout);
    if (paths.fill) {
      tailSvg.setAttribute("viewBox", `0 0 ${Math.round(stageW)} ${Math.round(stageH)}`);
      tailFillPath.setAttribute("d", paths.fill);
      tailStrokePath.setAttribute("d", paths.stroke);
      tailSvg.hidden = false;
    } else {
      tailSvg.hidden = true;
    }
  };

  const startTracking = () => {
    if (rafId || typeof requestAnimationFrame !== "function") return;
    let tick = 0;
    const step = () => {
      rafId = 0;
      if (destroyed || !visible) return;
      tick += 1;
      if (tick % 3 === 1) reposition();
      rafId = requestAnimationFrame(step);
    };
    rafId = requestAnimationFrame(step);
  };

  const hide = () => {
    clearHideTimer();
    stopTracking();
    visible = false;
    speaking = false;
    bubbleEl.classList.remove("is-visible", "is-speaking");
    bubbleEl.hidden = true;
    tailSvg.classList.remove("is-visible", "is-speaking", "is-error");
    tailSvg.hidden = true;
    try { onHide?.(); } catch (_) {}
  };

  const scheduleHide = (delayMs) => {
    clearHideTimer();
    if (!visible || hovered || speaking) return;
    hideTimer = setTimeout(() => {
      hideTimer = null;
      hide();
    }, Math.max(2500, Number(delayMs) || 5000));
  };

  const onEnter = () => {
    hovered = true;
    clearHideTimer();
  };
  const onLeave = () => {
    hovered = false;
    if (visible && !speaking) scheduleHide(3800);
  };
  const onClose = (ev) => {
    ev.stopPropagation();
    hide();
  };
  const onChipDelegate = (ev) => {
    const btn = ev.target?.closest?.("[data-bubble-chip-prompt]");
    if (!btn) return;
    ev.stopPropagation();
    const prompt = String(btn.dataset.bubbleChipPrompt || "").trim();
    if (!prompt) return;
    hide();
    try { onChipClick?.(prompt); } catch (_) {}
  };

  bubbleEl.addEventListener("pointerenter", onEnter);
  bubbleEl.addEventListener("pointerleave", onLeave);
  closeBtn?.addEventListener("click", onClose);
  chipsEl?.addEventListener("click", onChipDelegate);

  let resizeObs = null;
  if (typeof ResizeObserver === "function") {
    resizeObs = new ResizeObserver(() => {
      if (visible) reposition();
    });
    resizeObs.observe(containerEl);
  }

  return {
    show(text, { emoji = "", ok = true, speaking: isSpeaking = false, chips = [] } = {}) {
      if (destroyed) return;
      const cleanText = String(text || "").trim();
      const cleanEmoji = String(emoji || "").trim();
      if (!cleanText && !cleanEmoji) return;
      clearHideTimer();
      visible = true;
      speaking = Boolean(isSpeaking);
      if (emojiEl) emojiEl.textContent = cleanEmoji || (ok ? "💬" : "⚠");
      if (textEl) textEl.textContent = cleanText || cleanEmoji;
      if (chipsEl) {
        const validChips = Array.isArray(chips)
          ? chips.filter((c) => c && c.label && c.prompt).slice(0, 3)
          : [];
        if (validChips.length) {
          chipsEl.innerHTML = "";
          for (const c of validChips) {
            const b = document.createElement("button");
            b.type = "button";
            b.className = "pz-mouth-bubble-chip";
            b.dataset.bubbleChipPrompt = String(c.prompt);
            b.textContent = String(c.label);
            chipsEl.appendChild(b);
          }
          chipsEl.hidden = false;
        } else {
          chipsEl.innerHTML = "";
          chipsEl.hidden = true;
        }
      }
      bubbleEl.classList.toggle("is-error", !ok);
      bubbleEl.classList.toggle("is-speaking", speaking);
      bubbleEl.hidden = false;
      bubbleEl.classList.add("is-visible");
      tailSvg.classList.toggle("is-error", !ok);
      tailSvg.classList.toggle("is-speaking", speaking);
      tailSvg.classList.add("is-visible");
      reposition();
      startTracking();
      if (!speaking) {
        const readMs = Math.max(5500, Math.min(11500, 3800 + cleanText.length * 48));
        scheduleHide(readMs);
      }
    },

    setSpeaking(isSpeaking) {
      const next = Boolean(isSpeaking);
      const wasSpeaking = speaking;
      speaking = next;
      bubbleEl.classList.toggle("is-speaking", next);
      tailSvg.classList.toggle("is-speaking", next);
      if (wasSpeaking && !next && visible) {
        scheduleHide(4200);
      }
    },

    reposition,
    hide,

    destroy() {
      destroyed = true;
      clearHideTimer();
      stopTracking();
      resizeObs?.disconnect?.();
      bubbleEl.removeEventListener("pointerenter", onEnter);
      bubbleEl.removeEventListener("pointerleave", onLeave);
      closeBtn?.removeEventListener("click", onClose);
      chipsEl?.removeEventListener("click", onChipDelegate);
      tailSvg.remove();
      if (!existingEl) bubbleEl.remove();
    },
  };
}
