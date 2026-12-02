export const localTrendStyles = `
  #local-trend { margin: 12px auto; max-width: 1120px; }
  #trend-summary { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 16px; }
  #trend-heading { font-size: 18px; margin: 0; }
  #trend-price { font-size: 22px; font-weight: 600; font-variant-numeric: tabular-nums; }
  #trend-status, #trend-data-time { color: var(--vscode-descriptionForeground); }
  #trend-status { min-height: 1.5em; margin: 6px 0 0; }
  #trend-canvas { display: block; width: 100%; height: clamp(260px, 56vh, 500px); margin-top: 10px; }
  .boss-mode #trend-canvas { filter: grayscale(1); }
`;

export const localTrendMarkup = `
  <section id="local-trend" aria-labelledby="trend-heading">
    <div id="trend-summary">
      <h1 id="trend-heading">分时走势</h1>
      <span id="trend-price"></span>
      <span id="trend-data-time"></span>
    </div>
    <p id="trend-status" role="status">正在请求分时行情…</p>
    <canvas id="trend-canvas" role="img" aria-label="分时价格折线图"></canvas>
  </section>
`;

// Injected in the Webview's private VS Code API scope.
export const localTrendScript = `
  const canvas = document.getElementById('trend-canvas');
  const trendStatus = document.getElementById('trend-status');
  const price = document.getElementById('trend-price');
  const dataTime = document.getElementById('trend-data-time');
  const percentage = (value, previous) => (100 * (value / previous - 1)).toFixed(2) + '%';
  const timeLabel = minute => String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');
  const state = api.getState();
  let snapshot = state?.id === viewId ? state.snapshot : undefined;
  let hovered;
  const axisMinute = minute => minute > 690 ? Math.max(690, minute - 90) : minute;
  function drawTrend() {
    if (!snapshot || canvas.clientWidth === 0) return;
    const points = snapshot.points;
    const current = hovered ?? points[points.length - 1];
    const previous = snapshot.previousClose;
    const precision = points.some(point => Math.abs(point.price * 100 - Math.round(point.price * 100)) > 0.00001) ? 3 : 2;
    const fmt = value => value.toFixed(precision);
    const change = previous ? '  ' + (current.price > previous ? '+' : '') + percentage(current.price, previous) : '';
    price.textContent = fmt(current.price) + change;
    dataTime.textContent = snapshot.date + ' ' + timeLabel(current.minute) + ' · ' + snapshot.source;
    canvas.setAttribute('aria-label', '分时价格折线图，' + dataTime.textContent + '，' + price.textContent);

    const width = canvas.clientWidth, height = canvas.clientHeight;
    const scale = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);
    const theme = getComputedStyle(canvas);
    const grid = theme.getPropertyValue('--vscode-editorWidget-border').trim() || '#777';
    const text = theme.getPropertyValue('--vscode-descriptionForeground').trim() || '#888';
    const line = theme.getPropertyValue('--vscode-textLink-foreground').trim() || '#498dd9';
    const left = 56, top = 14, bottom = height - 30;
    const right = Math.max(left + 1, width - (previous ? 60 : 18));
    const low = Math.min(...points.map(point => point.price));
    const high = Math.max(...points.map(point => point.price));
    const center = previous ?? (low + high) / 2;
    const range = Math.max(0.02, Math.abs(high - center), Math.abs(low - center)) * 1.06;
    const start = Math.min(570, points[0].minute);
    const end = Math.max(900, points[points.length - 1].minute);
    const x = minute => left + (axisMinute(minute) - axisMinute(start)) / (axisMinute(end) - axisMinute(start)) * (right - left);
    const y = value => top + (center + range - value) / (2 * range) * (bottom - top);
    ctx.font = '11px sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = text;
    ctx.strokeStyle = grid;
    for (let i = 0; i <= 4; i++) {
      const value = center + range * (1 - i / 2);
      const row = y(value);
      ctx.beginPath();
      ctx.moveTo(left, row);
      ctx.lineTo(right, row);
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(fmt(value), left - 6, row);
      if (previous) {
        ctx.textAlign = 'left';
        ctx.fillText(percentage(value, previous), right + 6, row);
      }
    }
    ctx.textAlign = 'center';
    for (const minute of [570, 630, 690, 840, 900, ...(end > 900 ? [end] : [])]) {
      if (width < 400 && (minute === 630 || minute === 840 || (minute === 900 && end > 900))) continue;
      ctx.fillText(minute === 690 ? '11:30 / 13:00' : timeLabel(minute), x(minute), bottom + 16);
    }
    ctx.beginPath();
    ctx.strokeStyle = line;
    ctx.lineWidth = 1.6;
    points.forEach((point, i) => {
      if (i === 0) ctx.moveTo(x(point.minute), y(point.price));
      else ctx.lineTo(x(point.minute), y(point.price));
    });
    ctx.stroke();
    ctx.fillStyle = line;
    ctx.beginPath();
    ctx.arc(x(current.minute), y(current.price), 3, 0, Math.PI * 2);
    ctx.fill();
    canvas.onpointermove = event => {
      const offset = event.clientX - canvas.getBoundingClientRect().left;
      const nearest = points.reduce((best, point) => Math.abs(x(point.minute) - offset) < Math.abs(x(best.minute) - offset) ? point : best);
      if (nearest !== hovered) { hovered = nearest; drawTrend(); }
    };
  }
  canvas.onpointerleave = () => { hovered = undefined; drawTrend(); };
  new ResizeObserver(drawTrend).observe(canvas);
  new MutationObserver(drawTrend).observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
  if (snapshot) drawTrend();
  function updateTrend(message) {
    if (message.snapshot) {
      snapshot = message.snapshot;
      hovered = undefined;
      api.setState({ id: viewId, snapshot });
      drawTrend();
    }
    if (message.status === 'error') {
      trendStatus.textContent = snapshot ? '更新失败，保留上次行情。稍后自动重试。' : '暂时无法获取分时行情。可重试或打开图片版。';
    } else {
      trendStatus.textContent = message.status === 'live' ? '实时推送已连接' : '定时刷新';
    }
  }
`;
