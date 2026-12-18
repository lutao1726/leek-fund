export const localTrendStyles = `
  #local-trend { margin: 12px auto; max-width: 1120px; }
  #trend-periods { display:flex; gap:4px; margin-bottom:14px; }
  #trend-periods button { background:transparent; color:var(--vscode-foreground); border:0; border-radius:4px; padding:5px 14px; cursor:pointer; }
  #trend-periods button:hover { background:var(--vscode-list-hoverBackground); }
  #trend-periods button[aria-pressed=true] { background:var(--vscode-button-secondaryBackground); color:var(--vscode-button-secondaryForeground); box-shadow:inset 0 -2px var(--vscode-focusBorder); font-weight:600; }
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
    <div id="trend-periods" role="group" aria-label="走势周期">
      <button data-period="minute">分时</button>
      <button data-period="day">日线</button>
      <button data-period="week">周线</button>
      <button data-period="month">月线</button>
    </div>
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
  const labels = { minute: '分时', day: '日线', week: '周线', month: '月线' };
  const periods = document.querySelectorAll('#trend-periods button');
  let period = state?.id === viewId && Object.hasOwn(labels, state.period) ? state.period : 'minute';
  const historyByPeriod = state?.id === viewId ? state.historyByPeriod || {} : {};
  let hovered;
  let barIndex;
  function remember() { api.setState({ id: viewId, snapshot, period, historyByPeriod }); }
  function selectPeriod(next) {
    period = next;
    periods.forEach(item => item.setAttribute('aria-pressed', String(item.dataset.period === period)));
    document.getElementById('trend-heading').textContent = period === 'minute' ? '分时走势' : labels[period];
    hovered = barIndex = undefined;
    canvas.onpointermove = null;
    canvas.width = canvas.width;
    price.textContent = dataTime.textContent = '';
    canvas.setAttribute('aria-label', labels[period] + '行情');
    trendStatus.textContent = '正在请求' + labels[period] + '行情…';
    remember();
    drawTrend();
  }
  periods.forEach(item => item.onclick = () => {
    if (period === item.dataset.period) return;
    selectPeriod(item.dataset.period);
    post('stockTrendWatch', { period, restart: true });
  });
  function drawCandles() {
    const bars = historyByPeriod[period];
    if (!bars) return;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const scale = window.devicePixelRatio || 1;
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);
    const style = getComputedStyle(canvas);
    const ink = style.getPropertyValue('--vscode-descriptionForeground').trim() || '#888';
    const grid = style.getPropertyValue('--vscode-editorWidget-border').trim() || '#777';
    const left = 60, right = Math.max(61, w - 12), top = 12, bottom = Math.round(h * .70), base = h - 26;
    const rows = bars.rows.slice(-Math.max(12, Math.min(120, Math.floor((right-left)/8))));
    const index = Math.min(barIndex ?? rows.length - 1, rows.length - 1);
    const row = rows[index];
    const prev = bars.rows[bars.rows.length - rows.length + index - 1];
    const digits = rows.some(r => r.slice(1,5).some(v => Math.abs(v*100 - Math.round(v*100)) > .00001)) ? 3 : 2;
    const fmt = value => Number(value).toFixed(digits);
    price.textContent = fmt(row[2]) + (prev ? '  ' + (+row[2] > +prev[2] ? '+' : '') + percentage(+row[2], +prev[2]) : '');
    dataTime.textContent = row[0] + ' · 开 ' + fmt(row[1]) + '  高 ' + fmt(row[3]) + '  低 ' + fmt(row[4]) +
      '  收 ' + fmt(row[2]) + '  量 ' + (row[5] ? Number(row[5]).toLocaleString() : '—') + ' · ' + bars.source;
    canvas.setAttribute('aria-label', labels[period] + '蜡烛图，' + dataTime.textContent + '，' + price.textContent);
    const min = Math.min(...rows.map(r => +r[4])), max = Math.max(...rows.map(r => +r[3]));
    const padding = Math.max((max-min)*.06, .01);
    const step = (right-left)/rows.length;
    const body = Math.max(1, Math.min(18, Math.floor(step*.66)));
    const y = value => top + (max + padding - value)/(max-min+padding*2)*(bottom-top);
    const volume = Math.max(1, ...rows.map(r => +r[5] || 0));
    const line = (x1,y1,x2,y2,color) => {
      ctx.strokeStyle = color;
      ctx.beginPath(); ctx.moveTo(x1,y1); ctx.lineTo(x2,y2); ctx.stroke();
    };
    ctx.font = '11px sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';
    ctx.fillStyle = ink;
    for (let i=0; i<=4; i++) {
      const value = max+padding-(max-min+2*padding)*i/4;
      line(left,y(value),right,y(value),grid);
      ctx.fillText(fmt(value),left-6,y(value));
    }
    line(left,base,right,base,grid);
    ctx.fillText('成交量',left-6,bottom+18);
    if (barIndex !== undefined) {
      const center = left+(index+.5)*step;
      ctx.setLineDash([3,3]);
      line(center,top,center,base,ink);
      line(left,y(row[2]),right,y(row[2]),ink);
      ctx.setLineDash([]);
    }
    rows.forEach((r,i) => {
      const x = Math.round(left+(i+.5)*step)+.5;
      const up = +r[2] > +r[1];
      const color = up ? '#ef5350' : +r[2] < +r[1] ? '#20ab82' : ink;
      const a = y(r[1]), b = y(r[2]), size = Math.max(1,Math.abs(a-b));
      line(x,y(r[3]),x,Math.min(a,b),color);
      line(x,Math.max(a,b),x,y(r[4]),color);
      ctx.fillStyle = color;
      const draw = (position,height) => {
        if (up && body > 2 && height > 2) ctx.strokeRect(x-body/2,position,body,height);
        else ctx.fillRect(x-body/2,position,body,height);
      };
      draw(Math.min(a,b),size);
      if (+r[5] > 0) {
        const v = Math.max(1,(base-bottom-12)*r[5]/volume);
        draw(base-v,v);
      }
    });
    ctx.fillStyle = ink;
    const ticks = Math.min(rows.length, Math.max(1, Math.floor((right-left)/94)));
    for (let i=0; i<ticks; i++) {
      const t = ticks === 1 ? 1 : i/(ticks-1);
      ctx.textAlign = t === 1 ? 'right' : t === 0 ? 'left' : 'center';
      ctx.fillText(rows[Math.round(t*(rows.length-1))][0],left+t*(right-left),base+15);
    }
    canvas.onpointermove = event => {
      const offset = event.clientX - canvas.getBoundingClientRect().left;
      const next = Math.max(0,Math.min(rows.length-1, Math.floor((offset-left)/step)));
      if (next !== barIndex) { barIndex = next; drawTrend(); }
    };
  }
  const axisMinute = minute => minute > 690 ? Math.max(690, minute - 90) : minute;
  function drawTrend() {
    if (!canvas.clientWidth) return;
    if (period !== 'minute') return drawCandles();
    if (!snapshot) return;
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
  canvas.onpointerleave = () => { hovered = barIndex = undefined; drawTrend(); };
  new ResizeObserver(drawTrend).observe(canvas);
  new MutationObserver(drawTrend).observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
  selectPeriod(period);
  function updateTrend(message) {
    if ((message.period || 'minute') !== period) return;
    if (period !== 'minute') {
      if (message.candles) {
        historyByPeriod[period] = message.candles;
        remember();
        drawTrend();
      }
      trendStatus.textContent = message.status === 'error'
        ? (historyByPeriod[period] ? '更新失败，保留上次' + labels[period] + '。' : '暂时无法获取' + labels[period] + '，请重试。')
        : '未复权 · 定时刷新 · 最新一根可能尚未收盘';
      return;
    }
    if (message.snapshot) {
      snapshot = message.snapshot;
      hovered = undefined;
      remember();
      drawTrend();
    }
    if (message.status === 'error') {
      trendStatus.textContent = snapshot ? '更新失败，保留上次行情。稍后自动重试。' : '暂时无法获取分时行情。可重试或打开图片版。';
    } else {
      trendStatus.textContent = message.status === 'live' ? '实时推送已连接' : '定时刷新';
    }
  }
`;
