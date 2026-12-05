const PREFIX = "[Usage for T3 Chat Extension]";
const ANCHOR = ".chat-input-search-desktop";
const STOP_BUTTON = `button[aria-label="Cancel message"]`;
const USAGE_URL = "/api/trpc/getCustomerData?input=%7B%22json%22%3A%7B%7D%7D"; // t3.chat/api/trpc/getCustomerData?input={"json":{}}

let widget = null;
let popup = null;
let lastData = null;
let lastFetchAt = 0;
let isFetching = false;
let pendingRefreshTimer = null;

function toRemainingPercentage(usagePercentage) {
  if (usagePercentage == null) return null;
  return Math.min(100, Math.max(0, Math.round(100 - usagePercentage)));
}

function formatTimeRemaining(resetTimestamp) {
  if (!resetTimestamp) return "";
  const diff = resetTimestamp - Date.now();
  if (diff <= 0) return "now";
  const mins = Math.floor(diff / 60000);
  const days = Math.floor(mins / 1440);
  const hours = Math.floor(mins / 60);
  const remHours = Math.floor((mins % 1440) / 60);
  const remMins = mins % 60;
  if (days > 0 && remHours > 0) return `${days}d ${remHours}h`;
  if (days > 0) return `${days}d`;
  if (hours > 0 && remMins > 0) return `${hours}h ${remMins}m`;
  if (hours > 0) return `${hours}h`;
  if (mins > 0) return `${mins}m`;
  return "<1m";
}

function formatTimeSince(refreshTimestamp) {
  if (!refreshTimestamp) return "";
  const diff = Date.now() - refreshTimestamp;
  const secs = Math.floor(diff / 1000);
  const mins = Math.floor(secs / 60);
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  const remSecs = secs % 60;
  if (hours > 0 && remMins > 0) return `${hours}h ${remMins}m`;
  if (hours > 0) return `${hours}h`;
  if (mins > 0 && remSecs > 0) return `${mins}m ${remSecs}s`;
  if (mins > 0) return `${mins}m`;
  if (secs > 0) return `${secs}s`;
  return "<1s";
}

function formatResetPointInTime(resetTimestamp) {
  if (!resetTimestamp) return "";
  const current = new Date();
  const reset = new Date(resetTimestamp);
  const time = reset.toLocaleTimeString(undefined, { timeStyle: "short" });
  const date = reset.toLocaleDateString(undefined, { dateStyle: "medium" });
  const startCurrent = current.setHours(0, 0, 0, 0);
  const startReset = reset.setHours(0, 0, 0, 0);
  const relativeDayDifference = Math.round((startReset - startCurrent) / (1000 * 60 * 60 * 24));
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto", style: "short" });
  const relativeDayDifferenceString = rtf.format(relativeDayDifference, "day");
  if (relativeDayDifference >= 2) return `${date}, ${time}`;
  return `${relativeDayDifferenceString.charAt(0).toLocaleUpperCase() + relativeDayDifferenceString.slice(1)}, ${time}`;
}

function createWidget() {
  // Style
  const style = document.createElement("style");
  style.textContent = `      
    .umft3ext-loading {
      opacity: 0.65;
      filter: blur(1px);
      transition: opacity 150ms ease-out, filter 150ms ease-out;
    }

    .umft3ext-ring {
      --size: 16px;
      --thickness: 40%;
      --progress: 0%;
      --aa: 12%;

      @media (min-resolution: 2dppx) {
        --aa: 6%;
      }
      @media (min-resolution: 3dppx) {
        --aa: 4%;
      }

      width: var(--size);
      height: var(--size);
      border-radius: 50%;

      background: conic-gradient(
        var(--ring) 0%,
        var(--ring) calc(var(--progress) - 1%),
        var(--muted) var(--progress),
        var(--muted) 100%
      );

      -webkit-mask: radial-gradient(
        farthest-side,
        transparent calc(100% - var(--thickness)),
        #000 calc(100% - var(--thickness) + var(--aa))
      );
      mask: radial-gradient(
        farthest-side,
        transparent calc(100% - var(--thickness)),
        #000 calc(100% - var(--thickness) + var(--aa))
      );
    }
  `;

  // Widget container
  const container = document.createElement("div");
  container.className = "umft3ext-widget-container";

  // Button
  const button = document.createElement("button");
  button.type = "button";
  button.setAttribute("aria-label", "Refresh usage");
  button.className = [
    "umft3ext-widget-button",
    "cursor-pointer",
    "justify-center",
    "focus-visible:ring-1",
    "focus-visible:ring-ring",
    "focus-visible:outline-hidden",
    "active:scale-[0.97]",
    "hover:bg-muted/40",
    "h-8",
    "flex",
    "items-center",
    "rounded-lg",
    "text-xs",
    "px-2",
    "py-1.5",
    "transition-colors",
    "hover:text-foreground",
    "text-muted-foreground",
  ].join(" ");
  button.addEventListener("click", () => refresh(true));

  // Status text
  const status = document.createElement("span");
  status.className = "umft3ext-label";

  // Main metrics container
  const flexContainer = document.createElement("div");
  flexContainer.className = "umft3ext-flex-container flex items-center gap-2";

  const ringWithLabel = () => {
    const icon = document.createElement("div");
    icon.className = "umft3ext-ring";
    const label = document.createElement("span");
    label.className = "umft3ext-label";

    return { icon, label };
  };

  const baseRing = ringWithLabel();
  const burstRing = ringWithLabel();

  flexContainer.append(baseRing.icon, baseRing.label, burstRing.icon, burstRing.label);
  button.append(status, flexContainer);
  container.append(button, style);

  return { container, status, flexContainer, baseRing, burstRing };
}

function createPopup() {
  // Style
  const style = document.createElement("style");
  style.textContent = `
    .umft3ext-popup {
      width: 280px;
      inset: auto;
      margin: 0;
      opacity: 0;
      transform: translateY(8px) scale(0.95);
      transition:
        opacity 150ms ease-in,
        transform 150ms ease-in,
        display 150ms allow-discrete,
        overlay 150ms allow-discrete;
    }

    .umft3ext-popup:popover-open {
      opacity: 1;
      transform: translateY(0) scale(1);
    }

    @starting-style {
      .umft3ext-popup:popover-open {
        opacity: 0;
        transform: translateY(8px) scale(0.95);
      }
    }
  `;

  // Popup Container
  const popupContainer = document.createElement("div");
  popupContainer.setAttribute("popover", "manual");
  popupContainer.className = [
    "umft3ext-popup",
    "rounded-md",
    "border",
    "border-chat-border/40",
    "bg-card",
    "px-3",
    "py-1.5",
    "text-xs",
  ].join(" ");

  const flexContainer = document.createElement("div");
  flexContainer.className = "text-left flex flex-col items-start gap-2";

  const trigger = widget.container;
  function position() {
    const r = trigger.getBoundingClientRect();
    const width = popupContainer.offsetWidth;
    const height = popupContainer.offsetHeight;

    const left = Math.max(8, Math.min(r.left + r.width / 2 - width / 2, window.innerWidth - width - 8));
    const top = Math.max(8, r.top - height - 8);

    popupContainer.style.left = `${left}px`;
    popupContainer.style.top = `${top}px`;
  }

  trigger.addEventListener("mouseenter", () => {
    popupContainer.showPopover();
    position();
  });
  trigger.addEventListener("mouseleave", () => popupContainer.hidePopover());

  // Helper that creates a bar chart element and returns necessary fields
  const createBarChart = (labelText) => {
    const barChart = document.createElement("div");
    barChart.className = "umft3ext-popup-barchart-container flex flex-col gap-1 w-full";

    // Header row
    const headerRow = document.createElement("div");
    headerRow.className = "umft3ext-popup-barchart-header flex items-center justify-between text-xs";

    const barChartLabel = document.createElement("span");
    barChartLabel.className = "umft3ext-label text-foreground";
    barChartLabel.textContent = labelText;

    const barChartTime = document.createElement("span");
    barChartTime.className = "umft3ext-time font-medium text-muted-foreground";

    headerRow.append(barChartLabel, barChartTime);

    // Progress bar
    const progressTrack = document.createElement("div");
    progressTrack.className = "umft3ext-progress-track h-1.5 w-full overflow-hidden rounded-full bg-muted";

    const progressBar = document.createElement("div");
    progressBar.className = "umft3ext-progress-bar h-full rounded-full bg-primary";

    // Description text
    const barChartDescription = document.createElement("span");
    barChartDescription.className = "umft3ext-description text-muted-foreground/80";

    progressTrack.append(progressBar);
    barChart.append(headerRow, progressTrack, barChartDescription);

    return { barChart, barChartTime, barChartDescription, progressBar };
  };

  // Bar Charts
  const baseBarChart = createBarChart("Base");
  const burstBarChart = createBarChart("Burst");

  // Title
  const title = document.createElement("p");
  title.textContent = "Usage Limits";

  // Subtitle
  const subtitle = document.createElement("p");
  subtitle.className = "text-muted-foreground/80";
  subtitle.textContent = "Click to refresh";

  const titleContainer = document.createElement("div");
  titleContainer.append(title, subtitle);

  flexContainer.append(style, titleContainer, baseBarChart.barChart, burstBarChart.barChart);
  popupContainer.append(flexContainer);

  return { popupContainer, subtitle, baseBarChart, burstBarChart };
}

function renderWidget(data) {
  if (!widget) return;

  if (!data) {
    widget.status.textContent = "Usage unavailable (click to retry)";
    widget.status.classList.remove("hidden");
    widget.flexContainer.classList.add("hidden");
    return;
  }

  widget.status.classList.add("hidden");
  widget.flexContainer.classList.remove("hidden");

  const resetBaseText = data.resetBaseAt ? formatTimeRemaining(data.resetBaseAt) : "";

  // Display base ring values
  widget.baseRing.label.textContent = `${data.baseRemaining}% · ${resetBaseText}`;
  widget.baseRing.icon.style.setProperty("--progress", `${data.baseRemaining}%`);

  // Hide burst on free accounts
  const showBurst = data.isPaid;
  widget.burstRing.icon.classList.toggle("hidden", !showBurst);
  widget.burstRing.label.classList.toggle("hidden", !showBurst);

  if (showBurst) {
    // Display burst ring values
    widget.burstRing.label.textContent = `${data.burstRemaining}%`;
    widget.burstRing.icon.style.setProperty("--progress", `${data.burstRemaining}%`);
  }
}

function renderPopup(data) {
  if (!widget || !popup) return;

  popup.subtitle.textContent = lastFetchAt
    ? `Updated ${formatTimeSince(lastFetchAt)} ago, click to refresh`
    : "Click to refresh";

  // Data cannot be loaded, remove the bars, keep title and subtitle
  if (!data) {
    popup.baseBarChart.barChart.classList.add("hidden");
    popup.burstBarChart.barChart.classList.add("hidden");
    return;
  }

  popup.baseBarChart.barChart.classList.remove("hidden");

  const untilBaseReset = data.resetBaseAt ? formatTimeRemaining(data.resetBaseAt) : "";
  const resetBaseTime = data.resetBaseAt ? formatResetPointInTime(data.resetBaseAt) : "";
  const untilBurstReset = data.resetBurstAt ? formatTimeRemaining(data.resetBurstAt) : "";
  const resetBurstTime = data.resetBurstAt ? formatResetPointInTime(data.resetBurstAt) : "";

  // Display base bar chart
  popup.baseBarChart.barChartTime.textContent = `${data.baseRemaining}% · ${untilBaseReset}`;
  popup.baseBarChart.barChartDescription.textContent = `Resets ${resetBaseTime}`;
  popup.baseBarChart.progressBar.style.width = `${data.baseRemaining ?? 0}%`;

  // Hide burst on free accounts
  const showBurst = data.isPaid;
  popup.burstBarChart.barChart.classList.toggle("hidden", !showBurst);

  if (showBurst) {
    // Display burst bar chart
    popup.burstBarChart.barChartTime.textContent = `${data.burstRemaining}% · ${untilBurstReset}`;
    popup.burstBarChart.barChartDescription.textContent = `Resets ${resetBurstTime}`;
    popup.burstBarChart.progressBar.style.width = `${data.burstRemaining ?? 0}%`;
  }
}

async function fetchUsage() {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);

  try {
    const res = await fetch(USAGE_URL, {
      credentials: "include",
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }

    const json = await res.json();
    const data = json?.result?.data?.json ?? null;
    if (!data) return null;

    return {
      baseRemaining: toRemainingPercentage(data.usageFourHourPercentage),
      burstRemaining: toRemainingPercentage(data.usageMonthPercentage),
      resetBaseAt: data.usageFourHourNextResetAt ?? data.usageWindowNextResetAt,
      resetBurstAt: data.usageMonthNextResetAt ?? data.usageWindowNextResetAt,
      isPaid: typeof data.subTier === "string" && data.subTier.toLowerCase() !== "free",
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function refresh(force = false) {
  if (isFetching) return;
  const minInterval = force ? 1000 : 10000;
  if (Date.now() - lastFetchAt < minInterval) return;

  try {
    isFetching = true;

    // If the widget / popup already exists, add a loading state
    widget?.flexContainer?.classList.add("umft3ext-loading");
    popup?.baseBarChart?.barChart?.classList.add("umft3ext-loading");
    popup?.burstBarChart?.barChart?.classList.add("umft3ext-loading");

    lastData = await fetchUsage();
    lastFetchAt = Date.now();

    renderWidget(lastData);
    renderPopup(lastData);
  } catch (err) {
    console.warn(PREFIX, err);
    if (!lastData) {
      renderWidget(null);
      renderPopup(null);
    }
  } finally {
    isFetching = false;
    // If the widget / popup already exists, remove the loading state
    widget?.flexContainer?.classList.remove("umft3ext-loading");
    popup?.baseBarChart?.barChart?.classList.remove("umft3ext-loading");
    popup?.burstBarChart?.barChart?.classList.remove("umft3ext-loading");
  }
}

function scheduleRefresh(delayMs = 5000) {
  clearTimeout(pendingRefreshTimer);
  pendingRefreshTimer = setTimeout(() => refresh(true), delayMs);
}

function ensureMounted() {
  // Ensures that the widget stays mounted after navigation
  if (widget?.container.isConnected) return;

  const anchor = document.querySelector(ANCHOR);
  if (!anchor) return;

  widget = createWidget();
  popup = createPopup();
  widget.container.append(popup.popupContainer);
  anchor.after(widget.container);

  if (lastData) {
    renderWidget(lastData);
    renderPopup(lastData);
  } else {
    refresh(true);
  }
}

// Keep the countdown text accurate (update every 1s) without making network requests
// If any limit's refresh time has passed, refetch instead
const hasResetPassed = (data) => {
  const now = Date.now();
  return (data.resetBaseAt && data.resetBaseAt <= now) || (data.resetBurstAt && data.resetBurstAt <= now);
};

setInterval(() => {
  if (!lastData || document.visibilityState !== "visible") return;

  if (hasResetPassed(lastData)) {
    refresh();
    return;
  }
  renderWidget(lastData);
  renderPopup(lastData);
}, 5000);

// Refresh when returning to the tab (at most once every 10s, set by refresh)
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    refresh();
  }
});

// Refresh when switching windows (at most once every 10s, set by refresh)
window.addEventListener("focus", () => {
  refresh();
});

// Refresh when interacting with the page (at most once every 10s, set by refresh)
document.addEventListener(
  "pointerdown",
  () => {
    refresh();
  },
  { passive: true },
);

// Refresh 1s after stop button disappears (message was fully streamed)
let wasGenerating = false;
function checkStreamState() {
  const scope = widget?.container.closest("form");
  if (!scope) return;

  const isGenerating = Boolean(scope.querySelector(STOP_BUTTON));

  if (wasGenerating && !isGenerating) {
    scheduleRefresh(1000);
  }

  wasGenerating = isGenerating;
}

// Check for send button changes
// Limits checks during token streaming by using requestAnimationFrame
let rafScheduled = false;
new MutationObserver(() => {
  if (rafScheduled) return;
  rafScheduled = true;
  requestAnimationFrame(() => {
    rafScheduled = false;
    ensureMounted();
    checkStreamState();
  });
}).observe(document.body, {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: ["aria-label"],
});

ensureMounted();
