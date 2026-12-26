<script setup>
/**
 * ChartWidget.vue — one Chart.js chart inside a dashboard widget.
 *
 * Owns the chart instance's lifecycle: create on mount, destroy on
 * unmount, and update-in-place when the data or chart type changes
 * (rebuilding the whole chart on every keystroke would flicker and
 * leak canvases). Data is passed in already resolved by the parent;
 * this component knows nothing about sheets or bindings.
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Chart from 'chart.js/auto';

const props = defineProps({
  /** { labels: string[], datasets: { label, values: number[] }[] } */
  data: { type: Object, required: true },
  /** bar | line | pie | doughnut */
  chartType: { type: String, default: 'bar' },
});

const canvas = ref(null);
let chart = null;

const TYPES = ['bar', 'line', 'pie', 'doughnut'];
const PALETTE = ['#4f7cff', '#22c55e', '#f59e0b', '#ef4444', '#a855f7', '#14b8a6'];

function buildConfig() {
  const type = TYPES.includes(props.chartType) ? props.chartType : 'bar';
  const datasets = (props.data.datasets ?? []).map((d, i) => ({
    label: d.label,
    data: d.values,
    backgroundColor: type === 'bar' || type === 'line'
      ? PALETTE[i % PALETTE.length]
      : undefined,
    borderColor: type === 'line' ? PALETTE[i % PALETTE.length] : undefined,
    tension: 0.25,
  }));
  return {
    type,
    data: { labels: props.data.labels ?? [], datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 200 },
      plugins: { legend: { display: datasets.length > 1 } },
      scales: type === 'pie' || type === 'doughnut' ? {} : {
        y: { beginAtZero: true },
      },
    },
  };
}

onMounted(() => {
  chart = new Chart(canvas.value, buildConfig());
});

watch(
  () => props.chartType,
  () => {
    // Chart.js cannot switch type in-place; rebuild the instance.
    chart?.destroy();
    chart = new Chart(canvas.value, buildConfig());
  },
);

watch(
  () => props.data,
  () => {
    if (!chart) return;
    const next = buildConfig();
    chart.data = next.data;
    chart.options = next.options;
    chart.update();
  },
  { deep: true },
);

onBeforeUnmount(() => {
  chart?.destroy();
  chart = null;
});
</script>

<template>
  <canvas ref="canvas" class="chart-widget__canvas" />
</template>
