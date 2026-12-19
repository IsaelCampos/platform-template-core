'use strict';

document.addEventListener('DOMContentLoaded', () => {
  const dataNode = document.querySelector('#analytics-data');
  if (!dataNode || !window.Chart) return;
  let data;
  try { data = JSON.parse(dataNode.value || dataNode.textContent); } catch (_) { return; }
  const ptDate = value => {
    if (/^\d{4}-\d{2}$/.test(value)) return `${value.slice(5)}/${value.slice(0, 4)}`;
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return `${value.slice(8)}/${value.slice(5, 7)}`;
    return value;
  };
  const compactLabels = labels => labels.map(ptDate);
  const relevant = object => Object.entries(object).sort((a, b) => b[1] - a[1]).slice(0, 8);
  const make = (id, type, labels, values, options = {}) => {
    const canvas = document.querySelector(`#${id}`);
    if (!canvas || !labels.length) return;
    new window.Chart(canvas, { type, data: { labels: compactLabels(labels), datasets: [{ data: values, backgroundColor: options.backgroundColor, borderColor: '#31287d' }] }, options: { ...options, maxTicks: Math.max(2, Math.floor(canvas.clientWidth / 72)) } });
  };
  make('chart-revenue', 'line', data.labels, data.revenueCents, { backgroundColor: '#31287d', currency: true });
  make('chart-volume', 'bar', data.labels, data.volume, { backgroundColor: '#b86b45' });
  make('chart-payment', 'doughnut', Object.keys(data.byPayment), Object.values(data.byPayment), { currency: true });
  const tipos = relevant(data.byType);
  const horarios = relevant(data.byHour);
  make('chart-type', 'bar', tipos.map(([key]) => data.typeLabels?.[key] || key), tipos.map(([, value]) => value), { indexAxis: 'y', backgroundColor: '#4f8a78' });
  make('chart-hour', 'bar', horarios.map(item => item[0]), horarios.map(item => item[1]), { indexAxis: 'y', backgroundColor: '#d29b45' });
  const period = document.querySelector('#analytics-periodo');
  const custom = document.querySelectorAll('.analytics-custom');
  const updateCustom = () => custom.forEach(element => { element.hidden = period?.value !== 'personalizado'; });
  period?.addEventListener('change', updateCustom); updateCustom();
});
