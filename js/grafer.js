// Grafer med Chart.js. Farverne læses fra CSS-variablerne, så lyst og mørkt tema virker.
const Grafer = (() => {
  const aktive = {};
  const ANTAL_FARVER = 12;

  function css(navn) {
    return getComputedStyle(document.documentElement).getPropertyValue(navn).trim();
  }
  const seriefarve = (i) => css(`--serie-${(i % ANTAL_FARVER) + 1}`);

  function tegn(canvasId, config) {
    if (aktive[canvasId]) aktive[canvasId].destroy();
    const canvas = document.getElementById(canvasId);
    if (!canvas || typeof Chart === 'undefined') return;
    Chart.defaults.font.family = 'system-ui, -apple-system, "Segoe UI", sans-serif';
    Chart.defaults.color = css('--tekst-2');
    aktive[canvasId] = new Chart(canvas, config);
  }

  const krTooltip = {
    callbacks: {
      label: (c) => ` ${c.dataset.label || c.label}: ${Regnskab.formatKr(c.parsed.y ?? c.parsed)}`,
    },
  };

  // Cirkeldiagram med alle kategorier, største først.
  function cirkel(canvasId, poster) {
    poster = poster.filter((p) => p.vaerdi > 0).sort((a, b) => b.vaerdi - a.vaerdi);
    tegn(canvasId, {
      type: 'doughnut',
      data: {
        labels: poster.map((p) => p.navn),
        datasets: [{
          data: poster.map((p) => p.vaerdi),
          backgroundColor: poster.map((_, i) => seriefarve(i)),
          borderColor: css('--flade'),
          borderWidth: 2,
        }],
      },
      options: {
        cutout: '62%',
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: { callbacks: { label: (c) => ` ${c.label}: ${Regnskab.formatKr(c.parsed)}` } },
        },
      },
    });
    return poster.map((p, i) => ({ ...p, farve: seriefarve(i) }));
  }

  const akser = () => ({
    x: { grid: { display: false }, border: { color: css('--akse') } },
    y: {
      beginAtZero: true,
      grid: { color: css('--gitter') },
      border: { display: false },
      ticks: { callback: (v) => `${Math.round(v / 1000) === v / 1000 ? v / 1000 : (v / 1000).toFixed(1)} t.` },
    },
  });

  // serier: [{ navn, data: [...] }] – søjler pr. måned eller én linje.
  function udvikling(canvasId, etiketter, serier, somLinje) {
    tegn(canvasId, {
      type: somLinje ? 'line' : 'bar',
      data: {
        labels: etiketter,
        datasets: serier.map((s, i) => ({
          label: s.navn,
          data: s.data,
          backgroundColor: seriefarve(s.farve ?? i),
          borderColor: seriefarve(s.farve ?? i),
          borderWidth: 2,
          borderRadius: 4,
          pointRadius: 3,
          pointHoverRadius: 5,
          tension: 0.25,
        })),
      },
      options: {
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        scales: akser(),
        plugins: {
          legend: { display: serier.length > 1, labels: { boxWidth: 10, boxHeight: 10 } },
          tooltip: krTooltip,
        },
      },
    });
  }

  return { cirkel, udvikling, seriefarve };
})();
