<script setup lang="ts">
import { computed, ref, shallowRef, watchPostEffect } from "vue";
import { VeyIcon } from "@veydeck/vue";
import type {
  HostScanResult,
  HostState,
  HostVisualState,
} from "@/types/scanner";
import { t } from "@/i18n";

const props = defineProps<{
  ipList: string[];
  ipStates: Record<string, HostState>;
  results: HostScanResult[];
  interactive: boolean;
  collapsed?: boolean;
  split?: boolean;
  animated: boolean;
}>();

const emit = defineEmits<{
  select: [ip: string];
  toggle: [];
  focusGrid: [];
}>();

const hostStateVisuals = computed<
  Array<{
    status: HostVisualState;
    icon: string;
    label: string;
  }>
>(() => [
  { status: "pending", icon: "host-idle", label: t.value.legendIdle },
  { status: "unscanned", icon: "host-idle", label: t.value.legendUnscanned },
  { status: "unknown", icon: "host-idle", label: t.value.legendUnknown },
  { status: "scanning", icon: "host-scanning", label: t.value.legendScanning },
  {
    status: "alive-no-port",
    icon: "host-alive",
    label: t.value.legendAliveNoPort,
  },
  {
    status: "alive-with-port",
    icon: "host-open-ports",
    label: t.value.legendAliveWithPort,
  },
  {
    status: "offline",
    icon: "host-unresponsive",
    label: t.value.legendOffline,
  },
]);

const hostStateVisualMap = computed(
  () =>
    Object.fromEntries(
      hostStateVisuals.value.map((item) => [item.status, item]),
    ) as Record<HostVisualState, (typeof hostStateVisuals.value)[number]>,
);

/** 仅在中断报告中用“未扫描”或“未知”替换空闲图例。 */
const legend = computed(() => {
  const missing = Object.values(props.ipStates).find(
    (item) => item.status === "unscanned" || item.status === "unknown",
  )?.status;
  return hostStateVisuals.value.filter(({ status }) => {
    if (status === "pending" || status === "scanning") return !missing;
    if (status === "unknown" || status === "unscanned")
      return status === missing;
    return true;
  });
});

const focusedIndex = ref(0);

/** 网格只占一个 Tab 停靠点，纵向导航使用浏览器实际排出的列数。 */
function moveFocus(event: KeyboardEvent, index: number) {
  const grid = (event.currentTarget as HTMLElement).parentElement;
  if (!grid) return;
  const columns = getComputedStyle(grid).gridTemplateColumns.split(" ").length;
  const last = props.ipList.length - 1;
  const targets: Record<string, number> = {
    ArrowLeft: index - 1,
    ArrowRight: index + 1,
    ArrowUp: index - columns,
    ArrowDown: index + columns,
    Home: 0,
    End: last,
  };
  const target = targets[event.key];
  if (target === undefined) return;
  event.preventDefault();
  if (target < 0 || target > last) return;
  const cell = grid.children.item(target);
  if (cell instanceof HTMLButtonElement) cell.focus();
}

const anchor = shallowRef<HTMLButtonElement | null>(null);

/** 鼠标和键盘共用当前卡片，切换焦点时提示位置与内容同步更新。 */
function showDetails(event: Event) {
  if (event.currentTarget instanceof HTMLButtonElement)
    anchor.value = event.currentTarget;
}

const tooltip = ref<HTMLElement | null>(null);
const gridScroll = ref<HTMLElement | null>(null);
const hoveredIpDetails = computed(() => {
  const ip = anchor.value?.dataset.ip;
  if (!ip || !props.interactive || props.collapsed || !props.ipStates[ip])
    return null;
  const state = props.ipStates[ip];
  const result = props.results.find((item) => item.host === ip);
  return {
    ip,
    status: state.status,
    ports: state.ports ?? [],
    detail:
      result?.detail ||
      (state.status === "offline" ? t.value.unresponsive : ""),
  };
});

/**
 * @description 返回主机状态对应的图标与展示文案。
 */
function getHostVisual(status?: HostVisualState) {
  return hostStateVisualMap.value[status ?? "pending"];
}

/** 根据当前可视区域定位提示，滚动、换列和内容变更后重新检查边界。 */
watchPostEffect((onCleanup) => {
  const tip = tooltip.value;
  const viewport = gridScroll.value;
  const cell = anchor.value;
  if (!tip || !cell || !viewport) return;

  /** 提示浮在滚动容器之外，卡片离开可视区域时随之隐藏。 */
  const position = () => {
    const rect = cell.getBoundingClientRect();
    const bounds = viewport.getBoundingClientRect();
    const hidden =
      rect.bottom <= bounds.top ||
      rect.top >= bounds.bottom ||
      rect.bottom <= 0 ||
      rect.top >= window.innerHeight;
    tip.hidden = hidden;
    if (hidden) return;
    const gap = 8;
    const left = rect.left + (rect.width - tip.offsetWidth) / 2;
    const above = rect.top - tip.offsetHeight - gap;
    const top =
      above >= Math.max(bounds.top, gap) ||
      rect.bottom + tip.offsetHeight + gap > window.innerHeight
        ? above
        : rect.bottom + gap;
    tip.style.left =
      Math.max(gap, Math.min(left, window.innerWidth - tip.offsetWidth - gap)) +
      "px";
    tip.style.top = Math.max(gap, top) + "px";
  };

  const observer = new ResizeObserver(position);
  observer.observe(viewport);
  observer.observe(tip);
  position();
  window.addEventListener("scroll", position, true);
  onCleanup(() => {
    observer.disconnect();
    window.removeEventListener("scroll", position, true);
  });
});
</script>

<template>
  <section
    class="host-grid-panel"
    :class="{ collapsed, split, animated }"
    data-ui="host-grid"
  >
    <button
      type="button"
      class="host-grid-toolbar"
      data-slot="header"
      :aria-expanded="!collapsed"
      @click="emit('toggle')"
    >
      <div class="host-grid-title">
        <VeyIcon class="panel-chevron" name="chevron-down" :size="16" />
        <VeyIcon name="network" :size="18" />
        <span>{{ t.segmentHostStatus }}</span>
        <span class="host-grid-count">{{ ipList.length }} IP</span>
      </div>
      <div class="host-grid-legend" :aria-label="t.legendTitle">
        <span
          v-for="item in legend"
          :key="item.status"
          class="legend-item"
          :class="item.status"
        >
          <span class="legend-state-icon-box">
            <VeyIcon class="legend-state-icon" :name="item.icon" :size="14" />
          </span>
          {{ item.label }}
        </span>
      </div>
    </button>

    <div
      v-show="!collapsed"
      ref="gridScroll"
      @focusin="emit('focusGrid')"
      class="host-grid-scroll"
      data-slot="content"
    >
      <div class="host-grid">
        <button
          v-for="(ip, index) in ipList"
          :key="ip"
          type="button"
          class="host-grid-cell"
          :disabled="!interactive"
          :tabindex="
            interactive && index === Math.min(focusedIndex, ipList.length - 1)
              ? 0
              : -1
          "
          @keydown="moveFocus($event, index)"
          :class="ipStates[ip]?.status ?? 'pending'"
          :style="
            ipStates[ip]?.status === 'scanning'
              ? { '--scan-delay': '-' + ((index * 317) % 1800) + 'ms' }
              : undefined
          "
          data-ui="host-cell"
          :data-ip="ip"
          @keydown.esc="anchor = null"
          :aria-label="`${ip} ${getHostVisual(ipStates[ip]?.status).label}`"
          @mouseenter="showDetails"
          @mouseleave="anchor = null"
          @focus="
            focusedIndex = index;
            showDetails($event);
          "
          @blur="anchor = null"
          @click="emit('select', ip)"
        >
          <span class="host-octet" data-slot="ip-suffix">{{
            ip.slice(ip.lastIndexOf(".") + 1)
          }}</span>
          <span class="host-grid-cell-icon">
            <VeyIcon
              :name="getHostVisual(ipStates[ip]?.status).icon"
              :size="16"
            />
          </span>
        </button>
      </div>
    </div>
    <Teleport to="body">
      <span
        v-if="hoveredIpDetails"
        ref="tooltip"
        role="tooltip"
        class="host-grid-tooltip"
        data-ui="host-tooltip"
      >
        <span class="tooltip-ip">{{ hoveredIpDetails.ip }}</span>
        <span class="tooltip-status">
          {{ getHostVisual(hoveredIpDetails.status).label }}
        </span>
        <span v-if="hoveredIpDetails.detail" class="tooltip-detail">
          {{ hoveredIpDetails.detail }}
        </span>
        <span v-if="hoveredIpDetails.ports.length > 0" class="tooltip-ports">
          {{ t.portListHover(hoveredIpDetails.ports.join(", ")) }}
        </span>
      </span>
    </Teleport>
  </section>
</template>

<style scoped>
.host-grid-panel {
  background: var(--vdl-bg-panel);
  border: 1px solid var(--vdl-border-default);
  flex: 1 1 0;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border-radius: var(--vdl-radius-md);
  overflow: hidden;
}

/* 网格按实际行数占高，给下方报告保留标题和可滚动的详情区。 */
.host-grid-panel.split {
  flex: 0 1 auto;
  max-height: min(70%, calc(100% - 204px));
}

.host-grid-panel.split .host-grid-scroll {
  flex-basis: auto;
}

.host-grid-panel.collapsed {
  flex: 0 0 auto;
}

.host-grid-toolbar {
  width: 100%;
  min-height: 44px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--vdl-space-4);
  padding: var(--vdl-space-2) var(--vdl-space-4);
  background: var(--vdl-bg-panel);
  border-bottom: 1px solid var(--vdl-border-subtle);
  border-top: 0;
  border-left: 0;
  border-right: 0;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.host-grid-title {
  display: flex;
  align-items: center;
  gap: var(--vdl-space-2);
  color: var(--vdl-text-primary);
  font-size: var(--vdl-font-body-sm);
  font-weight: 650;
  white-space: nowrap;
}

.host-grid-title > :not(.panel-chevron):first-of-type {
  color: var(--vdl-primary);
}

.panel-chevron {
  color: var(--vdl-text-muted);
  transition: transform 0.18s ease;
}

.host-grid-toolbar[aria-expanded="false"] .panel-chevron {
  transform: rotate(-90deg);
}

.host-grid-count {
  padding: 2px 6px;
  border-radius: var(--vdl-radius-sm);
  color: var(--vdl-text-muted);
  background: var(--vdl-bg-muted);
  font-family: var(--vdl-font-mono);
  font-size: var(--vdl-font-caption);
  font-weight: 500;
}

.host-grid-legend {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: var(--vdl-space-3);
}

.legend-item {
  height: 18px;
  display: inline-flex;
  align-items: center;
  gap: var(--vdl-space-1);
  font-size: var(--vdl-font-caption);
  line-height: 18px;
  white-space: nowrap;
}

.legend-item.pending,
.legend-item.pending .legend-state-icon-box {
  color: var(--vdl-text-muted);
}

.legend-item.scanning,
.legend-item.scanning .legend-state-icon-box {
  color: var(--vdl-info);
}

.legend-item.alive-no-port,
.legend-item.alive-no-port .legend-state-icon-box {
  color: var(--vdl-success);
}

.legend-item.alive-with-port,
.legend-item.alive-with-port .legend-state-icon-box {
  color: var(--vdl-primary);
}

.legend-item.offline,
.legend-item.offline .legend-state-icon-box {
  color: var(--vdl-text-subtle);
}

.legend-state-icon-box {
  width: 14px;
  height: 14px;
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  line-height: 1;
  overflow: hidden;
}

.legend-state-icon-box :deep(.vl-icon),
.legend-state-icon-box :deep(svg) {
  display: block;
  width: 14px;
  height: 14px;
  transform: none !important;
  transition: none !important;
  animation: none !important;
}

.host-grid-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  padding: var(--vdl-space-3);
}

.host-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(40px, 1fr));
  grid-auto-rows: 40px;
  gap: 4px;
}

.host-grid-cell {
  max-width: 48px;
  align-content: center;
  gap: 2px;
  min-width: 0;
  display: grid;
  place-items: center;
  position: relative;
  padding: 0;
  border-radius: var(--vdl-radius-xs);
  border: 1px solid var(--vdl-border-subtle);
  background: var(--vdl-bg-card);
  color: var(--vdl-text-muted);
  cursor: pointer;
  transition:
    border-color 0.18s ease,
    background-color 0.18s ease,
    box-shadow 0.18s ease;
}

.host-grid-cell:disabled {
  cursor: default;
}
.host-grid-cell:enabled:hover,
.host-grid-cell:focus-visible {
  z-index: 10;
  outline: 2px solid var(--vdl-primary);
  box-shadow: var(--vdl-shadow-panel);
}

.host-grid-cell.unscanned,
.host-grid-cell.unknown {
  background: var(--vdl-bg-canvas);
  border-color: var(--vdl-border-subtle);
  color: var(--vdl-text-muted);
}

.host-grid-cell.pending {
  background: var(--vdl-bg-muted);
  border-color: var(--vdl-border-default);
}

.host-grid-cell.scanning {
  color: var(--vdl-info);
  background: var(--vdl-info-soft);
  border-color: var(--vdl-info);
}

/* 每张活动卡片独立扫线，负延迟让同时进入扫描的卡片从不同位置开始。 */
.animated .host-grid-cell.scanning {
  animation: host-border-pulse 900ms ease-in-out var(--scan-delay) infinite
    alternate;
}

.animated .host-grid-cell.scanning::after {
  content: "";
  position: absolute;
  z-index: 1;
  inset: 2px 3px auto;
  height: 2px;
  border-radius: var(--vdl-radius-xs);
  background: var(--vdl-primary);
  opacity: 0.6;
  pointer-events: none;
  animation: host-sweep 900ms ease-in-out var(--scan-delay) infinite alternate;
}

.animated .host-grid-cell.scanning .host-grid-cell-icon {
  animation: host-scanning-pulse 900ms ease-in-out var(--scan-delay) infinite
    alternate;
}

@keyframes host-sweep {
  to {
    transform: translateY(32px);
  }
}

@keyframes host-border-pulse {
  from {
    border-color: var(--vdl-border-brand);
  }
  to {
    border-color: var(--vdl-primary);
  }
}

.host-grid-cell.alive-no-port {
  color: var(--vdl-success);
  background: var(--vdl-success-soft);
  border-color: color-mix(
    in srgb,
    var(--vdl-success) 58%,
    var(--vdl-border-default)
  );
}

.host-grid-cell.alive-with-port {
  color: var(--vdl-primary);
  background: color-mix(in srgb, var(--vdl-primary) 10%, var(--vdl-bg-card));
  border-color: color-mix(
    in srgb,
    var(--vdl-primary) 58%,
    var(--vdl-border-default)
  );
}

.host-grid-cell.offline {
  color: var(--vdl-text-subtle);
  background: var(--vdl-bg-muted);
  border-style: dashed;
}

.host-octet {
  font: 600 11px/13px var(--vdl-font-mono);
}

.host-grid-cell-icon {
  display: grid;
  width: 16px;
  height: 16px;
}

.host-grid-tooltip {
  position: fixed;
  box-sizing: border-box;
  width: min(232px, calc(100vw - 16px));
  max-height: calc(50vh - 36px);
  overflow: hidden;
  overflow-wrap: anywhere;
  font-family: var(--vdl-font-family);
  display: flex;
  flex-direction: column;
  gap: var(--vdl-space-1);
  padding: var(--vdl-space-2) var(--vdl-space-3);
  border: 1px solid var(--vdl-border-default);
  border-radius: var(--vdl-radius-sm);
  background: var(--vdl-bg-panel);
  color: var(--vdl-text-secondary);
  box-shadow: var(--vdl-shadow-panel);
  font-size: var(--vdl-font-caption);
  line-height: 1.45;
  text-align: left;
  pointer-events: none;
  z-index: var(--vdl-z-index-popover);
}

.host-grid-tooltip[hidden] {
  display: none;
}

.tooltip-detail {
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.tooltip-ip {
  color: var(--vdl-text-primary);
  font-family: var(--vdl-font-mono);
  font-weight: 700;
}

.tooltip-status {
  color: currentColor;
  font-weight: 650;
}

.tooltip-ports {
  color: var(--vdl-primary);
  font-family: var(--vdl-font-mono);
}

@keyframes host-scanning-pulse {
  from {
    opacity: 0.45;
    transform: scale(0.86);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}

@media (max-width: 920px) {
  .host-grid-toolbar {
    align-items: flex-start;
    flex-direction: column;
  }

  .host-grid-legend {
    justify-content: flex-start;
  }
}
</style>
