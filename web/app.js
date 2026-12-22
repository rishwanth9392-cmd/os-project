/* KernelPulse Frontend Controller — Reference-Faithful Architectural Diorama Edition
 * Preserves existing WebSocket (ws/wss), REST API contracts, and honest telemetry.
 * Zero innerHTML injection with dynamic data • Zero fabricated numbers or logs.
 */
(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const BUFFER_CAP = 500;
  const GAUGE_ARC_LEN = Math.PI * 98; // r = 98

  let latest = null;
  let shown = null;
  let paused = false;
  let view = 'Events';
  let selectedSlot = null;
  let selectedMod = null;
  let lastSeenId = 0;
  let pendingProcesses = null;
  let lastPendingFetch = 0;
  let lastChartBars = [Array(60).fill(0), Array(60).fill(0)];
  let recentChildPids = [];

  // Stage pan/zoom
  let stageZoom = 1;
  let stagePanX = 0;
  let stagePanY = 0;
  let stageDragging = false;
  let dragOriginX = 0;
  let dragOriginY = 0;

  const prefersReducedMotion = () =>
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function svgEl(tag, attrs = {}) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    return el;
  }

  function showToast(msg) {
    const t = $('toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('is-visible');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => t.classList.remove('is-visible'), 2200);
  }

  function formatUptime(sec) {
    const s = Math.max(0, Number(sec) || 0);
    return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
      .map(n => String(n).padStart(2, '0'))
      .join(':');
  }

  function formatTime(iso) {
    try {
      return new Date(iso).toLocaleTimeString('en-GB');
    } catch {
      return '—';
    }
  }

  function buildGaugeTicks() {
    const g = $('gauge-ticks');
    if (!g) return;
    g.replaceChildren();
    const cx = 130, cy = 132;
    for (let i = 0; i <= 24; i++) {
      const a = Math.PI - (i / 24) * Math.PI;
      const major = i % 6 === 0;
      const r1 = major ? 79 : 83;
      const r2 = major ? 115 : 112;
      g.appendChild(svgEl('line', {
        x1: (cx + r1 * Math.cos(a)).toFixed(1),
        y1: (cy - r1 * Math.sin(a)).toFixed(1),
        x2: (cx + r2 * Math.cos(a)).toFixed(1),
        y2: (cy - r2 * Math.sin(a)).toFixed(1),
        'stroke-opacity': major ? '0.42' : '0.18',
        'stroke-width': major ? '1.3' : '0.9'
      }));
    }
  }

  // ---- WebSocket with wss:// HTTPS support & 2s auto-reconnect ----
  function setConnectionUI(state) {
    const conn = $('connection');
    const wsVal = $('meter-ws-val');
    const wsDot = $('meter-ws-dot');
    const wsBar = $('meter-ws-bar');
    const led1 = $('led-ws-1');
    const led2 = $('led-ws-2');

    if (state === 'connected') {
      conn.textContent = '● Connected';
      conn.className = 'conn-label is-ok';
      wsVal.textContent = 'Connected';
      wsDot.className = 'dot is-ok is-pulse';
      wsBar.className = 'micro-bar is-ok';
      wsBar.firstElementChild.style.width = '100%';
      if (led1) led1.setAttribute('fill', '#4cd98e');
      if (led2) led2.setAttribute('fill', '#f6cd7a');
    } else if (state === 'offline') {
      conn.textContent = 'Offline · retrying in 2s';
      conn.className = 'conn-label is-crit';
      wsVal.textContent = 'Retrying';
      wsDot.className = 'dot is-crit';
      wsBar.className = 'micro-bar is-crit';
      wsBar.firstElementChild.style.width = '20%';
      if (led1) led1.setAttribute('fill', '#e06d73');
      if (led2) led2.setAttribute('fill', '#e06d73');
    } else {
      conn.textContent = 'Connecting…';
      conn.className = 'conn-label is-warn';
      wsVal.textContent = 'Connecting';
      wsDot.className = 'dot is-warn';
      wsBar.className = 'micro-bar is-warn';
      wsBar.firstElementChild.style.width = '45%';
      if (led1) led1.setAttribute('fill', '#f6cd7a');
    }
  }

  function connect() {
    clearTimeout(connect._t);
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    let socket;
    try {
      socket = new WebSocket(protocol + '//' + location.host + '/ws/events');
    } catch {
      setConnectionUI('offline');
      connect._t = setTimeout(connect, 2000);
      return;
    }
    socket.onopen = () => setConnectionUI('connected');
    socket.onmessage = msg => {
      try {
        latest = JSON.parse(msg.data);
      } catch {
        return;
      }
      setConnectionUI('connected');
      if (!paused) render();
    };
    socket.onclose = () => {
      setConnectionUI('offline');
      connect._t = setTimeout(connect, 2000);
    };
  }

  async function refreshPendingProcesses(force = false) {
    const now = Date.now();
    if (!force && now - lastPendingFetch < 2500) return;
    lastPendingFetch = now;
    try {
      const res = await fetch('/api/processes', { cache: 'no-store' });
      if (res.ok) {
        pendingProcesses = await res.json();
        if (view === 'Parents' && shown) drawRows();
      }
    } catch {
      // Quietly tolerate transient offline state
    }
  }

  // ---- Inline SVG Area Sparkline ----
  function renderSparkline(svg, values, color = '#4cd98e') {
    if (!svg) return;
    svg.replaceChildren();
    const vb = (svg.getAttribute('viewBox') || '0 0 68 24').split(' ');
    const w = parseFloat(vb[2]) || 68;
    const h = parseFloat(vb[3]) || 24;
    const data = values.length > 1 ? values : [0, values[0] || 0];
    const max = Math.max(...data, 1);
    const pts = data.map((v, i) => [
      (i / (data.length - 1)) * w,
      h - 2 - (v / max) * (h - 5)
    ]);
    const lineD = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ');
    const areaD = `${lineD} L${w},${h} L0,${h} Z`;
    svg.appendChild(svgEl('path', { d: areaD, fill: color, 'fill-opacity': '0.26' }));
    svg.appendChild(svgEl('path', { d: lineD, fill: 'none', stroke: color, 'stroke-width': '1.6', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
    const last = pts[pts.length - 1];
    svg.appendChild(svgEl('circle', { cx: last[0].toFixed(1), cy: last[1].toFixed(1), r: '2.2', fill: color }));
  }

  // ---- Process Aggregation strictly from Real Events ----
  function buildProcessMap(events) {
    const procs = new Map();
    for (const e of events) {
      let rec = procs.get(e.pid);
      if (!rec) {
        rec = {
          pid: e.pid, ppid: e.ppid, parentName: e.parent_name,
          createName: null, exitName: null, name: e.name,
          createdCount: 0, exitedCount: 0, events: [],
          lastEvent: e, state: 'CREATE'
        };
        procs.set(e.pid, rec);
      }
      if (e.event === 'CREATE') {
        rec.createName = e.name;
        rec.ppid = e.ppid;
        rec.parentName = e.parent_name;
        rec.createdCount++;
      } else {
        rec.exitName = e.name;
        rec.exitedCount++;
        if (e.ppid != null && rec.ppid == null) rec.ppid = e.ppid;
        if (e.parent_name && !rec.parentName) rec.parentName = e.parent_name;
      }
      rec.name = e.name;
      rec.lastEvent = e;
      rec.events.push(e);
      rec.state = e.event;
    }
    return procs;
  }

  const isExecRenamed = rec => rec && rec.createName && rec.exitName && rec.createName !== rec.exitName;

  // ---- Top Header & Honest Mode/Source Telemetry ----
  function renderStatusHeader(s, procCount) {
    const modeEl = $('mode');
    modeEl.textContent = s.mode.toUpperCase();
    modeEl.className = 'mode-badge ' + (
      s.mode === 'live' ? 'is-live' : s.mode === 'replay' ? 'is-replay' : ''
    );
    $('ops-pids').textContent = `${procCount} PID${procCount === 1 ? '' : 's'}`;

    const prov = s.mode === 'live'
      ? 'Kernel module ' + (s.loaded ? 'loaded' : 'not detected')
      : s.mode === 'demo'
        ? 'Synthetic events • no kernel connection'
        : 'Recorded events • playback time';

    $('source').textContent = s.source;
    $('data-provenance').textContent = prov;

    const up = formatUptime(s.uptime);
    $('uptime').textContent = up;
    $('uptime-chip').textContent = up;

    const kVal = $('meter-kernel-val');
    const kDot = $('meter-kernel-dot');
    const kBar = $('meter-kernel-bar');
    const sDot = $('source-dot');

    if (s.mode === 'live' && s.loaded) {
      kVal.textContent = 'Loaded';
      kDot.className = 'dot is-ok is-pulse';
      kBar.className = 'micro-bar is-ok';
      sDot.className = 'dot is-ok is-pulse';
    } else if (s.mode === 'live') {
      kVal.textContent = 'Not detected';
      kDot.className = 'dot is-crit';
      kBar.className = 'micro-bar is-crit';
      sDot.className = 'dot is-crit';
    } else if (s.mode === 'replay') {
      kVal.textContent = 'Recorded';
      kDot.className = 'dot is-warn';
      kBar.className = 'micro-bar is-warn';
      sDot.className = 'dot is-warn';
    } else {
      kVal.textContent = 'Synthetic';
      kDot.className = 'dot is-warn';
      kBar.className = 'micro-bar is-warn';
      sDot.className = 'dot is-warn';
    }
  }

  // ---- Hero Semicircular Arc Gauge ----
  function renderGauge(s) {
    const created = Number(s.created) || 0;
    const exited = Number(s.exited) || 0;
    const unmatched = Number(s.unmatched) || 0;

    $('gauge-chip').textContent = `${exited} / ${created}`;
    $('gauge-sub').textContent = `${created} creates → ${exited} exits`;
    $('last-update').textContent = new Date().toLocaleTimeString('en-GB');

    const arc = $('gauge-arc');
    const needle = $('gauge-needle');
    const ndot = $('gauge-needle-dot');
    const pctEl = $('gauge-pct');
    const cap = $('gauge-caption');

    if (!created && !exited) {
      arc.setAttribute('stroke-dashoffset', GAUGE_ARC_LEN.toFixed(2));
      pctEl.replaceChildren(document.createTextNode('—'));
      const sp = document.createElement('span');
      sp.textContent = '%';
      pctEl.appendChild(sp);
      cap.textContent = 'Waiting for events';
      cap.className = 'gauge-caption is-warn';
      needle.setAttribute('opacity', '0.25');
      ndot.setAttribute('opacity', '0.25');
      return;
    }

    const ratio = created > 0 ? Math.min(1, exited / created) : 0;
    arc.setAttribute('stroke-dashoffset', (GAUGE_ARC_LEN * (1 - ratio)).toFixed(2));
    arc.style.transition = prefersReducedMotion() ? 'none' : 'stroke-dashoffset 440ms cubic-bezier(0.22,1,0.36,1)';

    const sourceErr = /unavailable|stopped|closed/i.test(s.source || '');
    if (sourceErr || (s.mode === 'live' && !s.loaded)) {
      arc.setAttribute('stroke', 'url(#gaugeGradCrit)');
      cap.textContent = s.mode === 'live' && !s.loaded ? 'Module not detected' : 'Source interrupted';
      cap.className = 'gauge-caption';
    } else if (unmatched > 0) {
      arc.setAttribute('stroke', 'url(#gaugeGradWarn)');
      cap.textContent = `${unmatched} unmatched pending`;
      cap.className = 'gauge-caption is-warn';
    } else {
      arc.setAttribute('stroke', 'url(#gaugeGradOk)');
      cap.textContent = 'Matched exits complete';
      cap.className = 'gauge-caption is-ok';
    }

    const pct = ratio * 100;
    pctEl.replaceChildren(document.createTextNode(pct.toFixed(pct % 1 === 0 ? 0 : 1)));
    const sp = document.createElement('span');
    sp.textContent = '%';
    pctEl.appendChild(sp);

    const a = Math.PI - ratio * Math.PI;
    const cx = 130, cy = 132;
    needle.setAttribute('x1', (cx + 74 * Math.cos(a)).toFixed(1));
    needle.setAttribute('y1', (cy - 74 * Math.sin(a)).toFixed(1));
    needle.setAttribute('x2', (cx + 120 * Math.cos(a)).toFixed(1));
    needle.setAttribute('y2', (cy - 120 * Math.sin(a)).toFixed(1));
    needle.setAttribute('opacity', '0.95');
    ndot.setAttribute('cx', (cx + 74 * Math.cos(a)).toFixed(1));
    ndot.setAttribute('cy', (cy - 74 * Math.sin(a)).toFixed(1));
    ndot.setAttribute('opacity', '0.95');
  }

  // ---- Alerts / Recent Events ----
  function renderAlerts(events, s) {
    const list = $('alerts-list');
    list.replaceChildren();
    $('alerts-chip').textContent = paused ? 'Paused' : `${Math.min(events.length, 2)} latest`;

    if (!events.length) {
      const empty = document.createElement('div');
      empty.className = 'alert-empty';
      empty.textContent = 'Waiting for scheduler probe events…';
      list.appendChild(empty);
      return;
    }

    const bucket = kind => {
      const arr = Array(12).fill(0);
      for (const e of events) {
        const age = s.uptime - e.second;
        if (age >= 0 && age < 60 && e.event === kind) {
          arr[Math.min(11, Math.max(0, 11 - Math.floor(age / 5)))]++;
        }
      }
      return arr;
    };
    const crSeries = bucket('CREATE');
    const exSeries = bucket('EXIT');

    for (const e of events.slice(-2).reverse()) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'alert-item';

      const info = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'alert-title';
      title.textContent = e.event === 'CREATE'
        ? `Process ${e.name} created`
        : `Leader ${e.name} exited`;

      const pill = document.createElement('span');
      pill.className = 'status-pill ' + (e.event === 'CREATE' ? 'status-pill--create' : 'status-pill--exit');
      pill.textContent = e.event;

      const tr = document.createElement('div');
      tr.className = 'alert-transition';
      tr.textContent = e.ppid != null
        ? `PPID ${e.ppid} → PID ${e.pid}`
        : `PID ${e.pid} · ${formatTime(e.received)}`;

      info.append(title, pill, tr);

      const sp = svgEl('svg', { class: 'alert-spark', viewBox: '0 0 68 26', 'aria-hidden': 'true' });
      renderSparkline(sp, e.event === 'CREATE' ? crSeries : exSeries, e.event === 'CREATE' ? '#4cd98e' : '#e06d73');

      btn.append(info, sp);
      btn.onclick = () => openProcessInspector(e.pid);
      list.appendChild(btn);
    }
  }

  // ---- 2x4 Indicators Grid (with dynamic white circular dial badges!) ----
  function renderIndicators(s, events, peak, procs) {
    $('created').textContent = s.created;
    $('unmatched').textContent = s.unmatched;
    $('exited').textContent = s.exited;
    $('kpi-pids').textContent = procs.size;

    // Dial needle angles respond to real values
    const crAngle = ((Number(s.created) || 0) % 100) * 2.4 - 40;
    const unAngle = Math.min(180, (Number(s.unmatched) || 0) * 35) - 10;
    $('dial-created').style.setProperty('--dial-angle', `${crAngle}deg`);
    $('dial-unmatched').style.setProperty('--dial-angle', `${unAngle}deg`);

    const total = Math.max(s.created + s.exited, 1);
    $('bar-created').style.width = `${Math.min(100, (s.created / total) * 100)}%`;
    $('bar-exited').style.width = `${Math.min(100, (s.exited / total) * 100)}%`;
    $('bar-unmatched').style.width = s.unmatched > 0
      ? `${Math.min(100, (s.unmatched / Math.max(s.created, 1)) * 100)}%`
      : '0%';
    $('ring-unmatched').className = 'kpi-ring ' + (s.unmatched > 0 ? 'is-warn' : '');
    $('bar-pids').style.width = procs.size ? '72%' : '0%';

    const recent10 = events.filter(e => s.uptime - e.second < 10 && s.uptime - e.second >= 0).length;
    const rateEl = $('kpi-rate');
    rateEl.replaceChildren(document.createTextNode((recent10 / 10).toFixed(1)));
    const rs = document.createElement('small');
    rs.textContent = '/s';
    rateEl.appendChild(rs);
    $('bar-rate').style.width = `${Math.min(100, (recent10 / 10) / Math.max(peak, 2) * 100)}%`;

    const peakEl = $('kpi-peak');
    peakEl.replaceChildren(document.createTextNode(String(peak)));
    const ps = document.createElement('small');
    ps.textContent = '/s';
    peakEl.appendChild(ps);
    $('bar-peak').style.width = peak > 0 ? '100%' : '0%';

    const bufEl = $('kpi-buffer');
    bufEl.replaceChildren(document.createTextNode(String(events.length)));
    const bs = document.createElement('small');
    bs.textContent = `/${BUFFER_CAP}`;
    bufEl.appendChild(bs);
    $('bar-buffer').style.width = `${Math.min(100, (events.length / BUFFER_CAP) * 100)}%`;

    let execCount = 0;
    for (const r of procs.values()) if (isExecRenamed(r)) execCount++;
    $('kpi-execs').textContent = execCount;
    $('bar-execs').style.width = execCount > 0 ? '68%' : '0%';
  }

  // ---- Wire Live Backend Data directly into the 3D Architectural Diorama SVG! ----
  function renderDiorama(s, events, procs) {
    // 1. Central Kernel Core Tower coloration (honest live vs demo/replay!)
    const fins = $('core-fins');
    const halo = $('core-halo');
    const crown = $('core-crown-led');
    const coreGrad = (s.mode === 'live' && s.loaded)
      ? 'url(#towerOk)'
      : (s.mode === 'live' || /unavailable|stopped|closed/i.test(s.source || ''))
        ? 'url(#towerCoral)'
        : 'url(#towerWarn)';
    const coreColor = (s.mode === 'live' && s.loaded)
      ? '#4cd98e'
      : (s.mode === 'live' || /unavailable|stopped|closed/i.test(s.source || ''))
        ? '#e06d73'
        : '#f6cd7a';

    if (fins) fins.querySelectorAll('rect').forEach(r => r.setAttribute('fill', coreGrad));
    if (halo) halo.setAttribute('fill', coreColor);
    if (crown) crown.setAttribute('fill', coreColor);

    // 2. Source Dish tag & LED
    $('tag-source-title').textContent = s.mode === 'live'
      ? (s.loaded ? 'procmon26.ko' : 'Probe Offline')
      : s.mode === 'replay' ? 'Replay File' : 'Sample Loop';
    $('tag-source-sub').textContent = s.mode === 'live'
      ? (s.loaded ? 'LIVE • LOADED' : 'NO KERNEL LINK')
      : s.mode === 'replay' ? 'RECORDED LOG' : 'DEMO • SYNTHETIC';
    $('led-source').setAttribute('fill', coreColor);

    // 3. Collector, Clock, Ops Center tags
    $('tag-collector-sub').textContent = s.source.length > 20 ? s.source.slice(0, 19) + '…' : s.source;
    $('tag-clock-sub').textContent = formatUptime(s.uptime);
    $('tag-ops-sub').textContent = `${s.created}C · ${s.exited}E`;

    // 4. Event Buffer Pool 4-blade tower glow
    $('tag-buffer-title').textContent = `Buffer Pool · ${events.length}/${BUFFER_CAP}`;
    const frac = events.length / BUFFER_CAP;
    const blades = ['buf-blade-1', 'buf-blade-2', 'buf-blade-3', 'buf-blade-4'];
    blades.forEach((id, i) => {
      const el = $(id);
      if (!el) return;
      const active = frac > (i * 0.22) || (i === 0 && events.length > 0);
      el.setAttribute('opacity', active ? '0.95' : '0.22');
      el.setAttribute('height', active ? String(10 + Math.min(24, Math.round(frac * 28))) : '8');
      el.setAttribute('y', active ? String(526 - (10 + Math.min(24, Math.round(frac * 28)))) : '518');
    });

    // 5. Latest Parent Router tag
    const lastWithParent = [...events].reverse().find(e => e.ppid != null);
    if (lastWithParent) {
      $('tag-parent-title').textContent = lastWithParent.parent_name || `Parent ${lastWithParent.ppid}`;
      $('tag-parent-sub').textContent = `PPID ${lastWithParent.ppid}`;
    } else {
      $('tag-parent-title').textContent = 'Parent Process';
      $('tag-parent-sub').textContent = 'awaiting fork';
    }

    // 6. Pending Creates Bank (48V Battery style)
    $('tag-pending-title').textContent = `Pending · ${s.unmatched}`;
    ['pend-cell-1', 'pend-cell-2', 'pend-cell-3'].forEach((id, idx) => {
      const cell = $(id);
      if (!cell) return;
      cell.setAttribute('fill', s.unmatched > idx ? '#f6cd7a' : '#68625b');
    });

    // 7. Child Process RRU Units (3 upright slots wired to REAL recent PIDs!)
    recentChildPids = [...procs.values()]
      .sort((a, b) => b.lastEvent.id - a.lastEvent.id)
      .slice(0, 3);

    for (let i = 0; i < 3; i++) {
      const rec = recentChildPids[i];
      const pidTxt = $(`child-pid-${i}`);
      const led = $(`child-led-${i}`);
      const slot = $(`child-slot-${i}`);
      if (rec) {
        pidTxt.textContent = String(rec.pid);
        const color = isExecRenamed(rec) && rec.state !== 'EXIT'
          ? '#f6cd7a'
          : rec.state === 'CREATE' ? '#4cd98e' : '#e06d73';
        led.setAttribute('fill', color);
        slot.setAttribute('aria-label', `Inspect ${rec.name} PID ${rec.pid}`);
      } else {
        pidTxt.textContent = '—';
        led.setAttribute('fill', '#8b837a');
        slot.setAttribute('aria-label', `Child slot ${i + 1} empty`);
      }
    }

    // Refresh connector to children color
    const childLink = $('link-to-children');
    if (childLink && recentChildPids[0]) {
      childLink.setAttribute('class', 'fiber-trace fiber-trace--dash ' +
        (recentChildPids[0].state === 'CREATE' ? 'fiber-trace--ok' : 'fiber-trace--crit'));
    }

    // Live-refresh open inspector if tracking a PID or module
    if (!$('inspector').hidden) {
      if (selectedSlot != null && recentChildPids[selectedSlot]) {
        openProcessInspector(recentChildPids[selectedSlot].pid, false);
      } else if (selectedMod) {
        openModuleInspector(selectedMod, false);
      }
    }
  }

  // ---- Floating Dark Frosted Inspector Callout ----
  function setInspectorChrome({ badgeText, badgeClass, iconClass, title, ratio, dotsLit, desc, meta, raw, sparkVals, sparkColor, onFilter, onLog }) {
    const card = $('inspector');
    card.hidden = false;
    $('insp-badge').textContent = badgeText;
    $('insp-badge').className = 'status-pill ' + badgeClass;
    $('insp-icon-tile').className = 'insp-icon-tile ' + iconClass;
    $('insp-title').textContent = title;
    $('insp-bar-fill').style.width = `${Math.max(4, Math.min(100, ratio))}%`;
    $('insp-bar-fill').style.background = sparkColor;

    const dots = $('insp-dots');
    dots.replaceChildren();
    for (let i = 0; i < 5; i++) {
      const el = document.createElement('i');
      if (i < dotsLit) el.className = 'is-on';
      dots.appendChild(el);
    }

    $('insp-desc').textContent = desc;
    $('insp-meta').textContent = meta;
    $('insp-raw').textContent = raw;
    renderSparkline($('insp-spark'), sparkVals, sparkColor);

    $('insp-filter-btn').onclick = onFilter;
    $('insp-log-btn').onclick = onLog;
  }

  function openProcessInspector(pid, clearMod = true) {
    if (!shown) return;
    if (clearMod) selectedMod = null;
    const procs = buildProcessMap(shown.events);
    const rec = procs.get(pid);
    if (!rec) return;
    const e = rec.lastEvent;
    const renamed = isExecRenamed(rec);

    setInspectorChrome({
      badgeText: renamed ? `EXEC · ${e.event}` : e.event,
      badgeClass: e.event === 'CREATE' ? 'status-pill--create' : 'status-pill--exit',
      iconClass: e.event === 'CREATE' ? 'is-ok' : '',
      title: `${rec.name} (PID ${rec.pid})`,
      ratio: rec.createdCount > 0 ? Math.min(100, (rec.exitedCount / rec.createdCount) * 100) : 100,
      dotsLit: Math.min(5, Math.max(1, rec.events.length)),
      desc: renamed
        ? `Inherited "${rec.createName}" at fork and became "${rec.exitName}" after exec while preserving PID ${rec.pid}.`
        : e.event === 'CREATE'
          ? `Created by ${rec.parentName || 'unknown parent'} (PPID ${rec.ppid ?? '—'}). Leader exit not yet observed.`
          : `Thread group leader exited. ${rec.ppid != null ? `Matched fork parent: ${rec.parentName || '—'} (PPID ${rec.ppid}).` : 'No matching CREATE in current buffer.'}`,
      meta: `${formatTime(e.received)}  ·  PPID ${rec.ppid ?? '—'}  ·  ${rec.events.length} event${rec.events.length === 1 ? '' : 's'}`,
      raw: e.raw,
      sparkVals: rec.events.slice(-10).map((ev, i) => ev.event === 'CREATE' ? 2 + (i % 2) : 1),
      sparkColor: e.event === 'CREATE' ? '#4cd98e' : '#e06d73',
      onFilter: () => {
        setSearch(String(rec.pid));
        switchView('Events');
        $('explorer-card').scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
      },
      onLog: () => {
        setSearch(String(rec.pid));
        switchView('Logs');
        $('explorer-card').scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
      }
    });
  }

  function openModuleInspector(modKey, focusHighlight = true) {
    if (!shown) return;
    selectedMod = modKey;
    selectedSlot = null;
    if (focusHighlight) {
      document.querySelectorAll('.mod-node').forEach(n => n.classList.toggle('is-selected', n.dataset.mod === modKey));
    }
    const s = shown.status;
    const events = shown.events;
    const ratio = s.created > 0 ? (s.exited / s.created) * 100 : 0;
    const spark = events.slice(-10).map((ev, i) => ev.event === 'CREATE' ? 2 + (i % 2) : 1);

    const defs = {
      core: {
        badge: s.mode === 'live' ? (s.loaded ? 'LOADED' : 'NOT DETECTED') : s.mode.toUpperCase(),
        cls: s.mode === 'live' ? (s.loaded ? 'status-pill--create' : 'status-pill--exit') : 'status-pill--warn',
        ic: s.mode === 'live' ? (s.loaded ? 'is-ok' : '') : 'is-warn',
        title: s.mode === 'live' ? 'procmon26 Kernel Probes' : `${s.mode.toUpperCase()} Event Core`,
        ratio: s.mode === 'live' && s.loaded ? 100 : ratio,
        desc: s.mode === 'live'
          ? (s.loaded ? 'Linux scheduler tracepoints sched_process_fork & sched_process_exit are loaded.' : 'No /sys/module/procmon26 directory detected on this host.')
          : s.mode === 'demo'
            ? 'Running synthetic events from sample.log — no Linux kernel module is connected.'
            : 'Replaying recorded procmon26 log lines — playback timing only.',
        meta: `${s.source} · Uptime ${formatUptime(s.uptime)}`,
        raw: events.length ? events[events.length - 1].raw : 'No events received yet.',
        color: s.mode === 'live' ? (s.loaded ? '#4cd98e' : '#e06d73') : '#f6cd7a'
      },
      source: {
        badge: s.mode.toUpperCase(),
        cls: s.mode === 'live' && s.loaded ? 'status-pill--create' : 'status-pill--warn',
        ic: s.mode === 'live' && s.loaded ? 'is-ok' : 'is-warn',
        title: 'Event Source Feed',
        ratio: 100,
        desc: `Active collector source: ${s.source}. The server never switches modes automatically.`,
        meta: `Created ${s.created} · Exited ${s.exited} · Unmatched ${s.unmatched}`,
        raw: `GET /api/status -> {"mode":"${s.mode}","loaded":${JSON.stringify(s.loaded)}}`,
        color: '#f6cd7a'
      },
      collector: {
        badge: 'FASTAPI',
        cls: 'status-pill--create',
        ic: 'is-ok',
        title: 'FastAPI Collector & Parser',
        ratio: 92,
        desc: 'Parses procmon26: CREATE and EXIT lines with strict regex matching and maintains the 500-event deque.',
        meta: 'Endpoints: /api/status · /api/events · /api/processes · /api/export',
        raw: events.length ? events[events.length - 1].raw : 'Awaiting first parsed line.',
        color: '#4cd98e'
      },
      clock: {
        badge: 'UPTIME',
        cls: 'status-pill--warn',
        ic: 'is-warn',
        title: 'Session Clock & Receipt Time',
        ratio: Math.min(100, (s.uptime % 60) * 1.66),
        desc: 'Activity graphs use local receipt time; original kernel timestamps are preserved in raw Logs.',
        meta: `Session uptime: ${formatUptime(s.uptime)}`,
        raw: events.length ? `Latest received: ${events[events.length - 1].received}` : 'No timestamps yet.',
        color: '#f6cd7a'
      },
      buffer: {
        badge: `${events.length}/500`,
        cls: events.length >= 450 ? 'status-pill--warn' : 'status-pill--create',
        ic: 'is-ok',
        title: 'Event Buffer Pool',
        ratio: (events.length / BUFFER_CAP) * 100,
        desc: 'In-memory ring buffer (deque maxlen=500) used by live views and CSV/JSON exports before filtering.',
        meta: `${((events.length / BUFFER_CAP) * 100).toFixed(1)}% utilized`,
        raw: 'GET /api/events (latest 500 retained)',
        color: '#4cd98e'
      },
      hub: {
        badge: 'WS STREAM',
        cls: 'status-pill--create',
        ic: 'is-ok',
        title: 'WebSocket Stream Hub',
        ratio: 100,
        desc: 'Pushes full {status, events} snapshots every 1s over same-origin ws:// or wss:// (HTTPS Render compatible).',
        meta: `Protocol: ${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws/events`,
        raw: 'Auto-reconnect: 2s backoff on disconnect',
        color: '#4cd98e'
      },
      ops: {
        badge: 'OPS VIEW',
        cls: 'status-pill--create',
        ic: 'is-ok',
        title: 'Process Operations Center',
        ratio,
        desc: `Tracking ${s.created} process creations and ${s.exited} thread group leader exits in this session.`,
        meta: `Exit-to-create ratio: ${ratio.toFixed(1)}%`,
        raw: 'Note: totals reset on server restart.',
        color: '#4cd98e'
      },
      parent: {
        badge: 'PARENT',
        cls: 'status-pill--warn',
        ic: 'is-warn',
        title: 'Latest Parent at Fork',
        ratio: 75,
        desc: 'Parent refers to the creating process at fork (task_tgid_nr(parent)). Matched onto EXIT events on best effort.',
        meta: $('tag-parent-title').textContent + ' · ' + $('tag-parent-sub').textContent,
        raw: 'Switch to Parents tab to inspect full lineage.',
        color: '#f6cd7a'
      },
      pending: {
        badge: `${s.unmatched} PENDING`,
        cls: s.unmatched > 0 ? 'status-pill--warn' : 'status-pill--create',
        ic: s.unmatched > 0 ? 'is-warn' : 'is-ok',
        title: 'Unmatched Active Creates',
        ratio: s.unmatched > 0 ? Math.min(100, s.unmatched * 25) : 0,
        desc: 'CREATE events whose leader EXIT has not yet been observed (capped at 10,000 in backend monitor.pending).',
        meta: 'REST endpoint: /api/processes',
        raw: s.unmatched ? `${s.unmatched} pending PID(s) awaiting exit.` : 'All observed creates have exited.',
        color: s.unmatched > 0 ? '#f6cd7a' : '#4cd98e'
      }
    };

    const info = defs[modKey] || defs.core;
    setInspectorChrome({
      badgeText: info.badge,
      badgeClass: info.cls,
      iconClass: info.ic,
      title: info.title,
      ratio: info.ratio,
      dotsLit: Math.min(5, Math.max(1, Math.round(info.ratio / 20))),
      desc: info.desc,
      meta: info.meta,
      raw: info.raw,
      sparkVals: spark.length ? spark : [0, 1, 0, 1],
      sparkColor: info.color,
      onFilter: () => {
        setSearch('');
        switchView(modKey === 'pending' || modKey === 'parent' ? 'Parents' : 'Events');
        $('explorer-card').scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
      },
      onLog: () => {
        switchView('Logs');
        $('explorer-card').scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
      }
    });
  }

  // ---- 60-Second Events per Second Activity Chart ----
  function renderChart(s, events) {
    const bars = [Array(60).fill(0), Array(60).fill(0)];
    for (const e of events) {
      const i = 59 - s.uptime + e.second;
      if (i >= 0 && i < 60) bars[Number(e.event === 'EXIT')][i]++;
    }
    lastChartBars = bars;
    const peak = Math.max(...bars.flat());
    $('peak').textContent = `Peak per series ${peak} / s · retained events`;

    const c = $('chart');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = c.width = Math.max(300, Math.floor(c.clientWidth * dpr));
    const h = c.height = Math.floor(132 * dpr);
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, w, h);

    const padTop = 10 * dpr, padBot = 8 * dpr, plotH = h - padTop - padBot;
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    for (let y = 0; y <= 4; y++) {
      ctx.fillRect(0, Math.round(padTop + (plotH / 4) * y), w, Math.max(1, dpr * 0.6));
    }

    const slotW = w / 60;
    const barW = Math.max(2 * dpr, slotW * 0.34);
    bars.forEach((series, j) => {
      ctx.fillStyle = j === 0 ? '#4cd98e' : '#e06d73';
      series.forEach((n, i) => {
        if (!n) return;
        const bh = Math.max(4 * dpr, (n / (peak || 1)) * (plotH - 2 * dpr));
        const bx = i * slotW + slotW * (j === 0 ? 0.14 : 0.52);
        const by = padTop + plotH - bh;
        const r = Math.min(barW / 2, 3 * dpr, bh / 2);
        ctx.beginPath();
        ctx.moveTo(bx, by + bh);
        ctx.lineTo(bx, by + r);
        ctx.quadraticCurveTo(bx, by, bx + r, by);
        ctx.lineTo(bx + barW - r, by);
        ctx.quadraticCurveTo(bx + barW, by, bx + barW, by + r);
        ctx.lineTo(bx + barW, by + bh);
        ctx.closePath();
        ctx.fill();
      });
    });
    return peak;
  }

  function setupChartTooltip() {
    const c = $('chart');
    const tip = $('chart-tooltip');
    c.addEventListener('mousemove', ev => {
      const rect = c.getBoundingClientRect();
      const idx = Math.max(0, Math.min(59, Math.floor(((ev.clientX - rect.left) / rect.width) * 60)));
      const ago = 59 - idx;
      tip.textContent = `${ago === 0 ? 'Now' : ago + 's ago'} · CREATE: ${lastChartBars[0][idx]} · EXIT: ${lastChartBars[1][idx]}`;
      tip.hidden = false;
      tip.style.left = `${Math.min(Math.max(ev.clientX - rect.left, 60), rect.width - 150)}px`;
    });
    c.addEventListener('mouseleave', () => { tip.hidden = true; });
  }

  // ---- Main Render ----
  function render() {
    if (!latest) return;
    shown = latest;
    const { status: s, events } = shown;
    const procs = buildProcessMap(events);

    renderStatusHeader(s, procs.size);
    renderGauge(s);
    const peak = renderChart(s, events);
    renderIndicators(s, events, peak, procs);
    renderAlerts(events, s);
    renderDiorama(s, events, procs);
    drawRows();

    $('count-events').textContent = events.length;
    $('count-logs').textContent = events.length;
    $('count-parents').textContent = new Set(events.filter(e => e.ppid != null).map(e => `${e.ppid}->${e.pid}`)).size;

    if (events.length) lastSeenId = Math.max(lastSeenId, events[events.length - 1].id || 0);
    if (view === 'Parents' && s.unmatched > 0) refreshPendingProcesses(false);
  }

  // ---- Unified Explorer (Events | Parents | Logs) ----
  function drawRows() {
    if (!shown) return;
    const q = $('query').value.trim().toLowerCase();
    const flt = $('filter').value;
    const rows = shown.events
      .filter(e => (!flt || flt === e.event) &&
        [e.pid, e.ppid, e.name, e.parent_name].join(' ').toLowerCase().includes(q))
      .reverse();

    const out = $('output');
    $('total').textContent = `${rows.length} matching event${rows.length === 1 ? '' : 's'}. `;
    const oldScroll = out.scrollTop;
    out.replaceChildren();

    if (!rows.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      const st = document.createElement('strong');
      st.textContent = q || flt ? 'No matching events' : 'No events recorded yet';
      const p = document.createElement('p');
      p.textContent = q || flt ? 'Clear the search box or switch the filter to All events.' : 'Waiting for events from the active source.';
      empty.append(st, p);
      out.append(empty);
      return;
    }

    const procs = buildProcessMap(shown.events);

    if (view === 'Events') {
      const table = document.createElement('table');
      const hr = table.createTHead().insertRow();
      for (const h of ['Received', 'Event', 'Process', 'PID', 'PPID', 'Parent at fork']) {
        const th = document.createElement('th');
        th.textContent = h;
        hr.appendChild(th);
      }
      const body = table.createTBody();
      const prevMark = Math.max(0, lastSeenId - 1);
      for (const e of rows) {
        const tr = body.insertRow();
        if (lastSeenId > 0 && e.id > prevMark) tr.className = 'is-new';
        tr.insertCell().textContent = formatTime(e.received);

        const evCell = tr.insertCell();
        const badge = document.createElement('span');
        badge.className = 'status-pill ' + (e.event === 'CREATE' ? 'status-pill--create' : 'status-pill--exit');
        badge.textContent = e.event;
        evCell.appendChild(badge);

        const nameCell = tr.insertCell();
        nameCell.className = 'proc-cell';
        nameCell.textContent = e.name ?? '—';
        const rec = procs.get(e.pid);
        if (e.event === 'EXIT' && isExecRenamed(rec)) {
          const ex = document.createElement('span');
          ex.className = 'exec-tag';
          ex.textContent = `from ${rec.createName}`;
          nameCell.appendChild(ex);
        }

        tr.insertCell().textContent = e.pid ?? '—';
        tr.insertCell().textContent = e.ppid ?? '—';
        tr.insertCell().textContent = e.parent_name ?? '—';
        tr.onclick = () => {
          openProcessInspector(e.pid);
          $('stage-card').scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
        };
      }
      out.append(table);
    } else if (view === 'Parents') {
      const wrap = document.createElement('div');
      wrap.className = 'parents-wrap';
      const linkMap = new Map();
      for (const e of rows) {
        if (e.ppid == null) continue;
        const k = `${e.ppid}|${e.pid}`;
        if (!linkMap.has(k) || e.id > linkMap.get(k).id) linkMap.set(k, e);
      }

      if (!linkMap.size) {
        const empty = document.createElement('div');
        empty.className = 'empty-state';
        const st = document.createElement('strong');
        st.textContent = 'No known parent links';
        const p = document.createElement('p');
        p.textContent = 'Parent links appear when CREATE or matched EXIT events are present.';
        empty.append(st, p);
        wrap.append(empty);
      } else {
        const grid = document.createElement('div');
        grid.className = 'parents-grid';
        for (const e of linkMap.values()) {
          const rec = procs.get(e.pid);
          const card = document.createElement('div');
          card.className = 'lineage-card';
          const head = document.createElement('div');
          head.className = 'lineage-head';
          const lbl = document.createElement('span');
          lbl.textContent = `${e.parent_name || 'parent'} → ${e.name}`;
          const b = document.createElement('span');
          b.className = 'status-pill ' + (e.event === 'CREATE' ? 'status-pill--create' : 'status-pill--exit');
          b.textContent = e.event;
          head.append(lbl, b);

          const chain = document.createElement('div');
          chain.className = 'lineage-chain';
          const pn = document.createElement('span');
          pn.className = 'lineage-node';
          pn.textContent = `${e.parent_name || '—'} (${e.ppid})`;
          const ar = document.createElement('span');
          ar.className = 'lineage-arrow';
          ar.textContent = '→';
          const cn = document.createElement('span');
          cn.className = 'lineage-node';
          cn.textContent = `${e.name} (${e.pid})`;
          chain.append(pn, ar, cn);
          card.append(head, chain);
          if (isExecRenamed(rec)) {
            const note = document.createElement('small');
            note.style.color = '#ffe29e';
            note.textContent = `Exec rename: ${rec.createName} → ${rec.exitName}`;
            card.append(note);
          }
          grid.append(card);
        }
        wrap.append(grid);
      }

      if (pendingProcesses && pendingProcesses.length) {
        const h = document.createElement('div');
        h.className = 'lineage-raw-title';
        h.textContent = `Unmatched Active Creates (${pendingProcesses.length} from /api/processes)`;
        const pre = document.createElement('pre');
        pre.className = 'log-pre';
        pre.textContent = pendingProcesses
          .slice(0, 40)
          .map(p => `${p.parent_name ?? '—'} (${p.ppid ?? '—'}) → PID ${p.pid}  [awaiting leader exit]`)
          .join('\n');
        wrap.append(h, pre);
      }

      const linksText = [...new Set(
        rows.filter(e => e.ppid != null).map(e => `${e.parent_name} (${e.ppid}) → ${e.name} (${e.pid})`)
      )];
      if (linksText.length) {
        const tb = document.createElement('div');
        tb.className = 'lineage-raw-title';
        const sp = document.createElement('span');
        sp.textContent = 'Text Lineage';
        const cb = document.createElement('button');
        cb.type = 'button';
        cb.className = 'hud-btn';
        cb.style.height = '24px';
        cb.style.fontSize = '10.5px';
        cb.textContent = 'Copy links';
        cb.onclick = () => copyText(linksText.join('\n'), 'Parent-child links copied');
        tb.append(sp, cb);
        const pre = document.createElement('pre');
        pre.className = 'log-pre';
        pre.textContent = linksText.join('\n');
        wrap.append(tb, pre);
      }
      out.append(wrap);
    } else {
      const tb = document.createElement('div');
      tb.className = 'logs-toolbar';
      const info = document.createElement('span');
      info.textContent = `${rows.length} raw kernel log line${rows.length === 1 ? '' : 's'} (newest first)`;
      const cb = document.createElement('button');
      cb.type = 'button';
      cb.className = 'hud-btn';
      cb.style.height = '24px';
      cb.style.fontSize = '10.5px';
      cb.textContent = 'Copy logs';
      cb.onclick = () => copyText(rows.map(r => r.raw).join('\n'), 'Raw kernel logs copied');
      tb.append(info, cb);

      const pre = document.createElement('pre');
      pre.className = 'log-pre';
      for (const e of rows) {
        const ln = document.createElement('span');
        ln.className = 'log-line';
        const raw = String(e.raw || '');
        const idx = raw.indexOf('procmon26: ');
        if (idx >= 0) {
          ln.appendChild(document.createTextNode(raw.slice(0, idx)));
          const mod = document.createElement('span');
          mod.className = 'log-kw-mod';
          mod.textContent = 'procmon26: ';
          ln.appendChild(mod);
          const rest = raw.slice(idx + 11);
          if (rest.startsWith('CREATE ')) {
            const kw = document.createElement('span');
            kw.className = 'log-kw-create';
            kw.textContent = 'CREATE';
            ln.append(kw, document.createTextNode(rest.slice(6)));
          } else if (rest.startsWith('EXIT ')) {
            const kw = document.createElement('span');
            kw.className = 'log-kw-exit';
            kw.textContent = 'EXIT';
            ln.append(kw, document.createTextNode(rest.slice(4)));
          } else {
            ln.appendChild(document.createTextNode(rest));
          }
        } else {
          ln.textContent = raw;
        }
        pre.appendChild(ln);
      }
      out.append(tb, pre);
    }

    out.scrollTop = oldScroll;
  }

  function copyText(text, msg) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => showToast(msg), () => showToast('Copy failed'));
    } else {
      showToast('Clipboard unavailable');
    }
  }

  function setSearch(val) {
    $('query').value = val;
    $('top-query').value = val;
    drawRows();
  }

  function setFilter(val) {
    $('filter').value = val;
    $('top-filter').value = val;
    drawRows();
  }

  function togglePause() {
    paused = !paused;
    const label = paused ? 'Resume' : 'Pause';
    $('pause').textContent = label;
    $('pause').setAttribute('aria-pressed', String(paused));
    $('pause').classList.toggle('is-active', paused);
    $('top-pause').setAttribute('aria-pressed', String(paused));
    $('top-pause').className = 'hud-btn ' + (paused ? 'is-active' : 'is-ok');
    $('top-pause').querySelector('.label-desktop').textContent = label;
    $('meter-feed-val').textContent = paused ? 'Paused' : 'Auto · 1s';
    $('meter-feed-dot').className = 'dot ' + (paused ? 'is-warn' : 'is-ok');
    $('meter-feed-bar').className = 'micro-bar ' + (paused ? 'is-warn' : 'is-ok');
    showToast(paused ? 'Stream paused' : 'Stream resumed');
    if (!paused) render();
  }

  function switchView(next) {
    view = next;
    document.querySelectorAll('[data-view]').forEach(btn => {
      const active = btn.dataset.view === next;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    if (next === 'Parents') refreshPendingProcesses(true);
    drawRows();
  }

  function applyTransform() {
    $('stage-world').style.transform = `translate(${stagePanX}px, ${stagePanY}px) scale(${stageZoom})`;
    $('stage-zoom-label').textContent = `${Math.round(stageZoom * 100)}%`;
  }

  function bindEvents() {
    buildGaugeTicks();
    setupChartTooltip();

    $('query').oninput = e => setSearch(e.target.value);
    $('top-query').oninput = e => setSearch(e.target.value);
    $('filter').onchange = e => setFilter(e.target.value);
    $('top-filter').onchange = e => setFilter(e.target.value);
    $('pause').onclick = togglePause;
    $('top-pause').onclick = togglePause;

    document.querySelectorAll('[data-view]').forEach(btn => {
      btn.onclick = () => switchView(btn.dataset.view);
    });
    document.querySelectorAll('[data-quick-filter]').forEach(btn => {
      btn.onclick = () => {
        setFilter(btn.dataset.quickFilter);
        switchView('Events');
        $('explorer-card').scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
      };
    });
    $('tile-unmatched').onclick = () => {
      switchView('Parents');
      refreshPendingProcesses(true);
      $('explorer-card').scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
    };

    // Click any 3D architectural diorama hardware module
    document.querySelectorAll('.mod-node[data-mod]').forEach(node => {
      node.onclick = () => openModuleInspector(node.dataset.mod);
      node.onkeydown = ev => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          openModuleInspector(node.dataset.mod);
        }
      };
    });

    // Click any real child process RRU slot
    for (let i = 0; i < 3; i++) {
      const slot = $(`child-slot-${i}`);
      slot.onclick = () => {
        if (!recentChildPids[i]) {
          showToast('Waiting for child process event');
          return;
        }
        selectedSlot = i;
        openProcessInspector(recentChildPids[i].pid);
      };
    }

    $('insp-close').onclick = () => {
      $('inspector').hidden = true;
      selectedMod = null;
      selectedSlot = null;
      document.querySelectorAll('.mod-node').forEach(n => n.classList.remove('is-selected'));
    };

    // 2D / 3D Architectural toggle
    $('btn-2d').onclick = () => {
      $('stage-card').classList.remove('is-3d');
      $('btn-2d').classList.add('is-active');
      $('btn-2d').setAttribute('aria-pressed', 'true');
      $('btn-3d').classList.remove('is-active');
      $('btn-3d').setAttribute('aria-pressed', 'false');
    };
    $('btn-3d').onclick = () => {
      $('stage-card').classList.add('is-3d');
      $('btn-3d').classList.add('is-active');
      $('btn-3d').setAttribute('aria-pressed', 'true');
      $('btn-2d').classList.remove('is-active');
      $('btn-2d').setAttribute('aria-pressed', 'false');
    };

    $('btn-jump-explorer').onclick = () => {
      $('explorer-card').scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
    };
    $('btn-fit').onclick = () => {
      stageZoom = 1; stagePanX = 0; stagePanY = 0; applyTransform();
    };
    $('btn-zoom-in').onclick = () => {
      stageZoom = Math.min(1.6, +(stageZoom + 0.12).toFixed(2)); applyTransform();
    };
    $('btn-zoom-out').onclick = () => {
      stageZoom = Math.max(0.68, +(stageZoom - 0.12).toFixed(2)); applyTransform();
    };
    $('btn-fullscreen').onclick = () => {
      const stage = $('stage-card');
      if (!document.fullscreenElement && stage.requestFullscreen) {
        stage.requestFullscreen().catch(() => showToast('Fullscreen unavailable'));
      } else if (document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }
    };

    // Drag to pan & wheel to zoom
    const vp = $('stage-viewport');
    vp.addEventListener('pointerdown', ev => {
      if (ev.target.closest('.mod-node, .inspector-card, button')) return;
      stageDragging = true;
      dragOriginX = ev.clientX - stagePanX;
      dragOriginY = ev.clientY - stagePanY;
      vp.setPointerCapture(ev.pointerId);
    });
    vp.addEventListener('pointermove', ev => {
      if (!stageDragging) return;
      stagePanX = ev.clientX - dragOriginX;
      stagePanY = ev.clientY - dragOriginY;
      applyTransform();
    });
    const endDrag = () => { stageDragging = false; };
    vp.addEventListener('pointerup', endDrag);
    vp.addEventListener('pointercancel', endDrag);
    vp.addEventListener('wheel', ev => {
      if (ev.target.closest('.inspector-card')) return;
      ev.preventDefault();
      stageZoom = Math.min(1.6, Math.max(0.68, +(stageZoom + (ev.deltaY < 0 ? 0.08 : -0.08)).toFixed(2)));
      applyTransform();
    }, { passive: false });

    document.addEventListener('keydown', ev => {
      if (ev.key === 'Escape' && !$('inspector').hidden) {
        $('inspector').hidden = true;
        selectedMod = null;
        selectedSlot = null;
      }
    });

    let raf = 0;
    window.addEventListener('resize', () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => { if (shown) renderChart(shown.status, shown.events); });
    });
  }

  bindEvents();
  connect();
})();
