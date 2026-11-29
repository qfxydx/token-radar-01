// app.js — Token Launch Radar dashboard. 100% local: all data comes from
// window.RADAR, set by ../data.js. No network, no fetch, no imports.
//
// Views (hash-routed):
//   ''                       the full board
//   #/protocol/<slug>        one protocol's detail view
//   #/filtered               the preset filtered view (top category, top
//                            chain among the Top 10, verdict FARM)

(function () {
  'use strict';

  var data = window.RADAR;
  if (!data || !Array.isArray(data.rows) || data.rows.length === 0) {
    document.body.innerHTML =
      '<div id="nodata"><h2>Token Launch Radar</h2><p>data.js did not load. Open this page from the ' +
      'submission output directory, where data.js sits beside dashboard/.</p></div>';
    return;
  }

  var rows = data.rows;
  var meta = data.meta || {};
  var validation = meta.validation || {};

  // ------------------------------------------------------------ formatting

  function esc(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function money(n) {
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(n >= 1e10 ? 0 : 1) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(0) + 'K';
    return '$' + Math.round(n);
  }

  function moneyFull(n) {
    return '$' + Math.round(n).toLocaleString('en-US');
  }

  function pct(x) {
    return (x * 100).toFixed(0) + '%';
  }

  function mult(x) {
    return x.toFixed(2) + '×';
  }

  function trend(change7d) {
    if (change7d === null || change7d === undefined) return '<span class="trend flat">—</span>';
    var cls = change7d > 0.5 ? 'up' : change7d < -0.5 ? 'down' : 'flat';
    var sign = change7d > 0 ? '+' : '';
    return '<span class="trend ' + cls + '">' + sign + change7d.toFixed(1) + '%</span>';
  }

  function chainList(chains) {
    if (chains.length <= 3) return chains.map(esc).join(', ');
    return chains.slice(0, 3).map(esc).join(', ') + ' +' + (chains.length - 3);
  }

  // ------------------------------------------------------------ header badges

  var badge = document.getElementById('badge-cv');
  if (validation.mdapePct !== undefined) {
    badge.innerHTML =
      'CV (n=' +
      validation.calibrationSampleSize +
      '): ρ <b>' +
      validation.spearmanRho.toFixed(2) +
      '</b> · ≤2× <b>' +
      Math.round(validation.within2xPct) +
      '%</b> · MdAPE <b>' +
      Math.round(validation.mdapePct) +
      '%</b>';
  }

  var integrityBadge = document.getElementById('badge-integrity');
  var integrity = meta.integrity || {};
  if (integrity.totalProtocols !== undefined && validation.calibrationSampleSize !== undefined) {
    var excluded = integrity.totalProtocols - validation.calibrationSampleSize - (integrity.rankedPreTokenCount || 0);
    integrityBadge.textContent =
      integrity.totalProtocols +
      ' TOTAL → ' +
      validation.calibrationSampleSize +
      ' LIVE · ' +
      excluded +
      ' EXCL · ' +
      (integrity.rankedPreTokenCount || 0) +
      ' RANKED (' +
      (integrity.watchlistCovered || 0) +
      '/' +
      (integrity.watchlistTotal || 0) +
      ' WL)';
  }

  // ------------------------------------------------------------ top 10 strip

  var top10 = rows.slice(0, 10);
  var strip = document.getElementById('top10');
  strip.innerHTML = top10
    .map(function (r) {
      return (
        '<div class="top-card' +
        (r.rank === 1 ? ' first' : '') +
        '" data-slug="' +
        esc(r.slug) +
        '" title="' +
        esc(r.name) +
        '">' +
        '<div class="t-rank">' +
        (r.rank === 1 ? 'TOP PICK' : '#' + r.rank) +
        '</div>' +
        '<div class="t-name">' +
        esc(r.name) +
        (r.onWatchlist ? ' <span class="wl">WL</span>' : '') +
        '</div>' +
        '<div class="t-value">' +
        money(r.impliedValue) +
        '</div>' +
        '<div class="t-verdict verdict ' +
        r.farmVerdict +
        '">' +
        r.farmVerdict +
        '</div>' +
        '</div>'
      );
    })
    .join('');

  // ------------------------------------------------------------ filters

  var qEl = document.getElementById('q');
  var catEl = document.getElementById('f-category');
  var chainEl = document.getElementById('f-chain');
  var verdictEl = document.getElementById('f-verdict');
  var sortEl = document.getElementById('f-sort');
  var countEl = document.getElementById('count');
  var rowsEl = document.getElementById('rows');
  var emptyEl = document.getElementById('empty');

  var categories = [];
  var chains = [];
  rows.forEach(function (r) {
    if (categories.indexOf(r.category) === -1) categories.push(r.category);
    r.chains.forEach(function (c) {
      if (chains.indexOf(c) === -1) chains.push(c);
    });
  });
  categories.sort();
  chains.sort();

  catEl.innerHTML = '<option value="">Category: all</option>' + categories.map(function (c) {
    return '<option value="' + esc(c) + '">' + esc(c) + '</option>';
  }).join('');
  chainEl.innerHTML = '<option value="">Chain: all</option>' + chains.map(function (c) {
    return '<option value="' + esc(c) + '">' + esc(c) + '</option>';
  }).join('');

  var state = { q: '', category: '', chain: '', verdict: '', sort: 'implied', preset: false };

  function visibleRows() {
    var q = state.q.trim().toLowerCase();
    var list = rows.filter(function (r) {
      if (q && r.name.toLowerCase().indexOf(q) === -1 && r.slug.toLowerCase().indexOf(q) === -1) return false;
      if (state.category && r.category !== state.category) return false;
      if (state.chain && r.chains.indexOf(state.chain) === -1) return false;
      if (state.verdict && r.farmVerdict !== state.verdict) return false;
      return true;
    });
    var key = state.sort;
    list.sort(function (a, b) {
      if (key === 'tvl') return b.tvl - a.tvl;
      if (key === 'odds') return b.tokenOdds - a.tokenOdds;
      if (key === 'ev') return b.farmEconomics.estNetEvPerHourUsd - a.farmEconomics.estNetEvPerHourUsd;
      return b.impliedValue - a.impliedValue;
    });
    return list;
  }

  function renderTable() {
    var list = visibleRows();
    countEl.textContent = 'Showing ' + list.length + ' of ' + rows.length;
    emptyEl.hidden = list.length !== 0;
    rowsEl.innerHTML = list
      .map(function (r) {
        return (
          '<tr data-slug="' +
          esc(r.slug) +
          '" class="' +
          (r.rank === 1 ? 'top1' : '') +
          '">' +
          '<td class="num">' +
          r.rank +
          '</td>' +
          '<td><div class="pname">' +
          esc(r.name) +
          (r.onWatchlist ? ' <span class="wl">WL</span>' : '') +
          '</div><div class="pmeta">' +
          esc(r.category) +
          ' · ' +
          chainList(r.chains) +
          trend(r.change7d) +
          '</div></td>' +
          '<td class="num">' +
          money(r.tvl) +
          '</td>' +
          '<td class="num">' +
          money(r.impliedValue) +
          '<div class="ci">' +
          money(r.impliedValueLower) +
          ' – ' +
          money(r.impliedValueUpper) +
          '</div></td>' +
          '<td class="num">' +
          pct(r.tokenOdds) +
          '</td>' +
          '<td class="num">' +
          mult(r.impliedMcapTvl) +
          '</td>' +
          '<td class="num">$' +
          r.farmEconomics.estNetEvPerHourUsd.toFixed(2) +
          '</td>' +
          '<td><span class="verdict ' +
          r.farmVerdict +
          '">' +
          r.farmVerdict +
          '</span></td>' +
          '</tr>'
        );
      })
      .join('');
  }

  function applyPreset() {
    // The (category, chain) pair with the most FARM rows, so the preset
    // filtered view always shows rows: the old top-category / top-chain
    // pick can match nothing once FARM is selective.
    var farmRows = rows.filter(function (r) {
      return r.farmVerdict === 'FARM';
    });
    var pairCounts = {};
    farmRows.forEach(function (r) {
      r.chains.forEach(function (c) {
        var key = r.category + '|' + c;
        pairCounts[key] = (pairCounts[key] || 0) + 1;
      });
    });
    var bestPair = Object.keys(pairCounts).sort(function (a, b) {
      return pairCounts[b] - pairCounts[a] || (a < b ? -1 : 1);
    })[0];
    var topCat = bestPair.split('|')[0];
    var topChain = bestPair.split('|')[1];
    state.category = topCat;
    state.chain = topChain;
    state.verdict = 'FARM';
    state.sort = 'implied';
    state.preset = true;
    catEl.value = topCat;
    chainEl.value = topChain;
    verdictEl.querySelectorAll('button').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-verdict') === 'FARM');
    });
    var filters = document.getElementById('filters');
    var old = document.getElementById('preset-chips');
    if (old) old.remove();
    var chips = document.createElement('div');
    chips.id = 'preset-chips';
    chips.className = 'chips';
    chips.innerHTML =
      '<span class="chip">CATEGORY: ' +
      esc(topCat) +
      '</span><span class="chip">CHAIN: ' +
      esc(topChain) +
      '</span><span class="chip">VERDICT: FARM</span>';
    filters.appendChild(chips);
    renderTable();
  }

  function clearPreset() {
    state.preset = false;
    var old = document.getElementById('preset-chips');
    if (old) old.remove();
  }

  qEl.addEventListener('input', function () {
    state.q = qEl.value;
    clearPreset();
    renderTable();
  });
  catEl.addEventListener('change', function () {
    state.category = catEl.value;
    clearPreset();
    renderTable();
  });
  chainEl.addEventListener('change', function () {
    state.chain = chainEl.value;
    clearPreset();
    renderTable();
  });
  sortEl.addEventListener('change', function () {
    state.sort = sortEl.value;
    renderTable();
  });
  verdictEl.addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (!b) return;
    state.verdict = b.getAttribute('data-verdict');
    verdictEl.querySelectorAll('button').forEach(function (x) {
      x.classList.toggle('on', x === b);
    });
    clearPreset();
    renderTable();
  });

  document.getElementById('csv').addEventListener('click', function () {
    var list = visibleRows();
    var head = 'rank,slug,name,category,chains,tvl_usd,implied_value_usd,token_odds,implied_multiple,net_ev_per_hour_usd,verdict\n';
    var body = list
      .map(function (r) {
        return [
          r.rank,
          r.slug,
          '"' + r.name.replace(/"/g, '""') + '"',
          '"' + r.category.replace(/"/g, '""') + '"',
          '"' + r.chains.join(';') + '"',
          r.tvl,
          r.impliedValue,
          r.tokenOdds,
          r.impliedMcapTvl,
          r.farmEconomics.estNetEvPerHourUsd,
          r.farmVerdict,
        ].join(',');
      })
      .join('\n');
    var blob = new Blob([head + body + '\n'], { type: 'text/csv' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'token-launch-radar.csv';
    a.click();
    setTimeout(function () {
      URL.revokeObjectURL(a.href);
    }, 1000);
  });

  // ------------------------------------------------------------ detail view

  var detailEl = document.getElementById('detail');

  function renderDetail(slug) {
    var r = null;
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].slug === slug) {
        r = rows[i];
        break;
      }
    }
    if (!r) {
      detailEl.hidden = true;
      return;
    }
    var f = r.factors;
    var econ = r.farmEconomics;
    function signed(x) {
      return (x >= 0 ? ' + ' : ' − ') + '<b>' + Math.abs(x) + '</b>';
    }
    var stepsHtml = r.farmPlan.steps
      .map(function (s) {
        return (
          '<li><b>' +
          esc(s.action) +
          '</b><div class="s-meta">' +
          esc(s.phase) +
          ' · ' +
          esc(s.chain) +
          ' · ' +
          s.estMinutes +
          ' min · ~$' +
          s.estCostUsd +
          ' gas — Proof: ' +
          esc(s.proof) +
          '</div></li>'
        );
      })
      .join('');
    var compsHtml = r.comparables
      .map(function (c) {
        return (
          '<tr><td>' +
          esc(c.name) +
          '</td><td>' +
          esc(c.category) +
          '</td><td class="num">' +
          money(c.tvl) +
          '</td><td class="num">' +
          money(c.mcap) +
          '</td><td class="num">' +
          mult(c.mcapTvl) +
          '</td></tr>'
        );
      })
      .join('');
    var risksHtml = r.farmPlan.risks.map(function (x) {
      return '<li>' + esc(x) + '</li>';
    }).join('');
    detailEl.innerHTML =
      '<button class="close" type="button" id="d-close">CLOSE ✕</button>' +
      '<h2>' +
      esc(r.name) +
      (r.onWatchlist ? ' <span class="wl">WL</span>' : '') +
      '</h2>' +
      '<div class="d-sub">#' +
      r.rank +
      ' · ' +
      esc(r.category) +
      ' · ' +
      chainList(r.chains) +
      ' · TVL rank #' +
      r.tvlRank +
      ' · age ' +
      (r.ageDays < 0 ? 'unknown' : r.ageDays + ' days') +
      '</div>' +
      '<div class="big-row"><span class="big-value">' +
      money(r.impliedValue) +
      '</span><span class="big-label">IMPLIED LAUNCH VALUE · P25–P75 interval ' +
      money(r.impliedValueLower) +
      ' – ' +
      money(r.impliedValueUpper) +
      '</span></div>' +
      '<h3>Valuation</h3><div class="card"><div class="formula">' +
      'ln(mcap) = <b>' +
      f.betaIntercept +
      '</b>' +
      signed(f.betaTvl) +
      '·ln(TVL)' +
      signed(f.betaChains) +
      '·ln(chains)' +
      signed(f.betaMomentum) +
      '·momentum<br>' +
      'V_launch = exp(ŷ) = <b>' +
      money(r.conditionalLaunchValue) +
      '</b><br>' +
      '× P(token) <b>' +
      pct(r.tokenOdds) +
      '</b> (maturity ×' +
      f.maturityAdj +
      ') = <b>' +
      money(r.impliedValue) +
      '</b></div>' +
      '<table class="comps"><thead><tr><th>Comparable (live token)</th><th>Category</th><th class="num">TVL</th><th class="num">Mcap</th><th class="num">Mcap/TVL</th></tr></thead><tbody>' +
      compsHtml +
      '</tbody></table></div>' +
      '<h3>Farm plan — ' +
      r.farmVerdict +
      '</h3><div class="card">' +
      '<div class="kpi-strip">' +
      '<div class="kpi"><div class="kpi-v">$' +
      econ.estNetEvPerHourUsd.toFixed(2) +
      '</div><div class="kpi-k">EV / HR</div></div>' +
      '<div class="kpi"><div class="kpi-v">' +
      moneyFull(econ.expectedAirdropUsd) +
      '</div><div class="kpi-k">EXPECTED AIRDROP</div></div>' +
      '<div class="kpi"><div class="kpi-v">' +
      moneyFull(econ.estCapitalRequiredUsd) +
      '</div><div class="kpi-k">CAPITAL REQUIRED</div></div>' +
      '<div class="kpi"><div class="kpi-v">' +
      moneyFull(econ.estGasAndSlippageUsd) +
      '</div><div class="kpi-k">GAS + SLIPPAGE</div></div>' +
      '<div class="kpi"><div class="kpi-v">' +
      econ.estHoursTotal +
      ' h</div><div class="kpi-k">TOTAL TIME</div></div>' +
      '</div>' +
      '<div class="foot-note">Retail farmer: $1,500 capital · 5% airdrop pool · 8× activity multiplier · ' +
      'gas by chain (ETH $6, L2 $0.05, SOL/SUI $0.01) + $5 slippage.</div></div>' +
      '<h3>Steps</h3><div class="card"><ol class="steps">' +
      stepsHtml +
      '</ol></div>' +
      '<h3>Risks</h3><div class="card"><ul class="risks">' +
      risksHtml +
      '</ul></div>';
    detailEl.hidden = false;
    document.getElementById('d-close').addEventListener('click', function () {
      location.hash = '';
    });
  }

  // ------------------------------------------------------------ routing

  function route() {
    var hash = location.hash || '';
    var m = hash.match(/^#\/protocol\/(.+)$/);
    if (m) {
      renderDetail(decodeURIComponent(m[1]));
      return;
    }
    detailEl.hidden = true;
    if (hash === '#/filtered') {
      applyPreset();
      return;
    }
    clearPreset();
    renderTable();
  }

  document.addEventListener('click', function (e) {
    var card = e.target.closest('.top-card');
    if (card) {
      location.hash = '#/protocol/' + encodeURIComponent(card.getAttribute('data-slug'));
      return;
    }
    var tr = e.target.closest('#rows tr');
    if (tr) location.hash = '#/protocol/' + encodeURIComponent(tr.getAttribute('data-slug'));
  });
  window.addEventListener('hashchange', route);

  renderTable();
  route();
})();
