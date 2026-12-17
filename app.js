(() => {
  'use strict';

  const NODE_URL = 'https://167-104-171-197.sslip.io';
  const ATOMIC_UNITS = 100000000n;
  const REFRESH_MS = 45000;
  const HOME_PARTS = ['.intro', '.search-panel', '#stats-grid', '.content-grid', '.info-banner'];
  const main = document.querySelector('#main');
  const overviewNav = document.querySelector('.nav-link[href="#/"]');
  const latestNav = document.querySelector('.nav-link[href="#latest-blocks"]');
  const statusWrap = document.querySelector('.header-status');
  const liveTag = document.querySelector('.live-tag');
  const resultRoot = document.createElement('div');
  resultRoot.id = 'result-view';
  resultRoot.className = 'result-view';
  resultRoot.hidden = true;
  main.append(resultRoot);

  let requestId = 0;
  let routeId = 0;
  let refreshTimer = null;
  let toastTimer = null;

  const $ = (selector, root = document) => root.querySelector(selector);
  const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
  const formatInteger = (value) => Number(value || 0).toLocaleString('en-US', { maximumFractionDigits: 0 });
  const asBigInt = (value) => {
    try { return BigInt(String(value ?? '0')); } catch { return 0n; }
  };

  function formatAmount(atomic) {
    const amount = asBigInt(atomic);
    const sign = amount < 0n ? '-' : '';
    const absolute = amount < 0n ? -amount : amount;
    const whole = absolute / ATOMIC_UNITS;
    const fraction = (absolute % ATOMIC_UNITS).toString().padStart(8, '0').replace(/0+$/, '');
    const wholeText = whole.toLocaleString('en-US');
    return `${sign}${wholeText}${fraction ? `.${fraction}` : ''}`;
  }

  function formatCompactAmount(atomic) {
    const amount = asBigInt(atomic);
    const sign = amount < 0n ? -1n : 1n;
    const absolute = amount < 0n ? -amount : amount;
    return formatAmount(sign * ((absolute / 10000n) * 10000n));
  }

  function short(value, edge = 9) {
    const text = String(value ?? '');
    return text.length > edge * 2 + 3 ? `${text.slice(0, edge)}…${text.slice(-edge)}` : text;
  }

  function bytesToHex(value) {
    if (Array.isArray(value)) return value.map((byte) => Number(byte).toString(16).padStart(2, '0')).join('');
    if (value instanceof Uint8Array) return Array.from(value, (byte) => byte.toString(16).padStart(2, '0')).join('');
    return String(value ?? '');
  }

  function timeAgo(timestamp) {
    const seconds = Math.max(0, Math.floor(Date.now() / 1000) - Number(timestamp || 0));
    if (seconds < 60) return `${seconds}s ago`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
    return `${Math.floor(seconds / 86400)}d ago`;
  }

  function fullTime(timestamp) {
    const date = new Date(Number(timestamp || 0) * 1000);
    if (Number.isNaN(date.getTime())) return 'Unknown';
    return `${new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'UTC' }).format(date)} UTC`;
  }

  function formatDifficulty(info) {
    if (info.difficulty_bits_hex) return `0x${String(info.difficulty_bits_hex).replace(/^0x/i, '').toLowerCase()}`;
    const bits = Number(info.difficulty_bits);
    return Number.isFinite(bits) ? `0x${bits.toString(16).padStart(8, '0')}` : '—';
  }

  async function rpc(method, params = []) {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    let response;
    try {
      response = await fetch(NODE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', method, params, id: ++requestId }),
        signal: controller.signal
      });
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('The public node took too long to respond.');
      throw new Error('Could not connect to the public node. Check your connection and try again.');
    } finally {
      window.clearTimeout(timeout);
    }
    if (!response.ok) throw new Error(`The public node returned HTTP ${response.status}.`);
    let payload;
    try {
      const raw = await response.text();
      const exactIntegers = raw.replace(/(:\s*)(-?\d{16,})(?=\s*[,}\]])/g, (match, prefix, digits) => {
        return Number.isSafeInteger(Number(digits)) ? match : `${prefix}\"${digits}\"`;
      });
      payload = JSON.parse(exactIntegers);
    } catch { throw new Error('The public node returned an unreadable response.'); }
    if (payload.error) throw new Error(payload.error.message || 'The public node returned an RPC error.');
    if (!Object.prototype.hasOwnProperty.call(payload, 'result')) throw new Error('The public node response was incomplete.');
    return payload.result;
  }

  async function getBlock(identifier) {
    const response = /^\d+$/.test(String(identifier))
      ? await rpc('getblockbyheight', [Number(identifier)])
      : await rpc('getblockbyhash', [String(identifier).toLowerCase()]);
    if (!response?.block?.header) throw new Error('The node returned an incomplete block.');
    const block = response.block;
    const header = block.header;
    return {
      hash: String(response.hash ?? ''),
      height: Number(header.height),
      time: Number(header.timestamp),
      previous: bytesToHex(header.prev_hash),
      merkle: bytesToHex(header.merkle_root),
      bits: Number(header.target_bits),
      nonce: header.nonce,
      version: header.version,
      coinbase: block.coinbase || {},
      transactions: Array.isArray(block.transactions) ? block.transactions : []
    };
  }

  function setConnection(isOnline) {
    statusWrap?.classList.toggle('is-live', isOnline);
    statusWrap?.classList.toggle('is-offline', !isOnline);
    const status = $('#network-status');
    if (status) status.textContent = isOnline ? 'Connected' : 'Node unavailable';
    if (liveTag) {
      liveTag.classList.toggle('is-offline', !isOnline);
      liveTag.innerHTML = `<span class="live-tag-dot"></span>${isOnline ? 'LIVE DATA' : 'NODE OFFLINE'}`;
    }
  }

  function showToast(message) {
    const toast = $('#toast');
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('is-visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove('is-visible'), 2600);
  }

  function updateOverview(info, token) {
    if (token !== routeId) return;
    const minted = asBigInt(info.total_minted_atomic);
    const maximum = asBigInt(info.max_supply_atomic);
    const height = Number(info.blocks ?? 0);
    const chain = String(info.chain || 'Kovium');
    const percent = maximum > 0n ? Number((minted * 10000n) / maximum) / 100 : 0;
    const percentText = `${percent.toFixed(2)}%`;

    $('#stat-height').textContent = formatInteger(height);
    $('#stat-minted').textContent = `${formatCompactAmount(minted)} KOV`;
    $('#stat-minted-note').textContent = maximum > 0n ? `of ${formatCompactAmount(maximum)} KOV maximum supply` : 'KOV issued by the network';
    $('#stat-mempool').textContent = formatInteger(info.mempool_size);
    $('#stat-utxos').textContent = formatInteger(info.utxo_count);
    $('#network-name').textContent = chain.toLowerCase() === 'mainnet' ? 'Kovium mainnet' : `Kovium ${chain}`;
    $('#detail-chain').textContent = chain;
    $('#detail-difficulty').textContent = formatDifficulty(info);
    $('#detail-mempool').textContent = formatInteger(info.mempool_size);
    $('#detail-utxos').textContent = formatInteger(info.utxo_count);
    $('#supply-percent').textContent = percentText;
    $('#supply-minted').textContent = `${formatCompactAmount(minted)} KOV`;
    $('#supply-max').textContent = `${formatCompactAmount(maximum)} KOV`;
    $('#supply-bar').style.width = `${Math.min(Math.max(percent, 0), 100)}%`;
    $('#supply-progress').setAttribute('aria-valuenow', String(Math.min(Math.max(percent, 0), 100)));
    $('#best-block-hash').textContent = short(info.bestblockhash, 16);
    $('#best-block-link').href = `#/block/${encodeURIComponent(String(info.bestblockhash || ''))}`;
    $('#updated-label').textContent = `Updated ${new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(new Date())}`;
  }

  function renderBlockRows(blocks, token) {
    if (token !== routeId) return;
    const tbody = $('#block-rows');
    const valid = blocks.filter(Boolean).sort((a, b) => b.height - a.height);
    if (!valid.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="table-message">No recent block data is available.</td></tr>';
      return;
    }
    tbody.innerHTML = valid.map((block) => {
      const miner = String(block.coinbase.miner_address || 'Unknown');
      const reward = formatAmount(block.coinbase.reward_atomic);
      return `<tr>
        <td><a href="#/block/${encodeURIComponent(block.height)}">${formatInteger(block.height)}</a></td>
        <td class="age-cell" title="${escapeHtml(fullTime(block.time))}">${escapeHtml(timeAgo(block.time))}</td>
        <td class="tx-count">${formatInteger(block.transactions.length)}</td>
        <td class="miner-cell"><a class="miner-link mono" href="#/address/${encodeURIComponent(miner)}" title="${escapeHtml(miner)}"><span class="miner-dot" aria-hidden="true"></span>${escapeHtml(short(miner, 7))}</a></td>
        <td class="reward-cell">${escapeHtml(reward)}<span class="reward-unit">KOV</span></td>
      </tr>`;
    }).join('');
  }

  async function loadOverview(token) {
    const tbody = $('#block-rows');
    if (tbody) tbody.innerHTML = '<tr><td colspan="5" class="table-message"><span class="loading-pulse"></span>Refreshing public network data…</td></tr>';
    try {
      const info = await rpc('getblockchaininfo');
      if (token !== routeId) return;
      setConnection(true);
      updateOverview(info, token);
      const top = Math.max(0, Number(info.blocks || 0));
      const count = Math.min(10, top + 1);
      const results = await Promise.allSettled(Array.from({ length: count }, (_, index) => getBlock(top - index)));
      if (token !== routeId) return;
      const blocks = results.filter((item) => item.status === 'fulfilled').map((item) => item.value);
      renderBlockRows(blocks, token);
      if (!blocks.length && count) showToast('Network statistics loaded, but recent blocks could not be retrieved.');
    } catch (error) {
      if (token !== routeId) return;
      setConnection(false);
      if (tbody) tbody.innerHTML = `<tr><td colspan="5" class="table-message">${escapeHtml(error.message || 'Could not load network data.')} <button class="inline-retry" type="button" data-action="retry-home">Retry</button></td></tr>`;
      $('#updated-label').textContent = 'Waiting for network data';
    }
  }

  function showError(title, detail, token) {
    if (token !== routeId) return;
    resultRoot.innerHTML = `<article class="panel error-state"><span class="error-mark" aria-hidden="true">!</span><div><h2>${escapeHtml(title)}</h2><p>${escapeHtml(detail)}</p></div></article>`;
  }

  function copyButton(value, label = 'Copy') {
    return `<button class="copy-control" type="button" data-copy="${escapeHtml(value)}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}"><svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><rect x="8" y="8" width="11" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"></rect><path d="M16 8V5.8A1.8 1.8 0 0 0 14.2 4H6A2 2 0 0 0 4 6v9a2 2 0 0 0 2 2h2" fill="none" stroke="currentColor" stroke-width="1.6"></path></svg></button>`;
  }

  function detailRow(label, value, isMono = false) {
    return `<div><dt>${escapeHtml(label)}</dt><dd class="${isMono ? 'mono hash-value' : ''}">${value}</dd></div>`;
  }

  async function renderBlock(identifier, token) {
    resultRoot.innerHTML = '<article class="panel loading-state"><span class="loading-pulse"></span>Loading block details…</article>';
    try {
      const block = await getBlock(identifier);
      if (token !== routeId) return;
      const height = Number(block.height);
      const previousLink = height > 0
        ? `<a href="#/block/${encodeURIComponent(block.previous)}">${escapeHtml(short(block.previous, 20))}</a>`
        : '<span class="muted-value">Genesis block</span>';
      const totalFees = block.transactions.reduce((sum, tx) => sum + asBigInt(tx.fee_atomic), 0n);
      const rewardText = `${escapeHtml(formatAmount(block.coinbase.reward_atomic))} KOV${totalFees ? ` <span class="muted-value">+ ${escapeHtml(formatAmount(totalFees))} fees</span>` : ''}`;
      const header = `<div class="result-title-row"><div><div class="section-kicker">BLOCK DETAILS</div><h1>Block ${formatInteger(height)}</h1><p class="result-subtitle">Confirmed on the Kovium chain.</p></div><div class="result-actions"><a class="small-button" href="#/block/${encodeURIComponent(Math.max(0, height - 1))}" ${height === 0 ? 'aria-disabled="true" tabindex="-1"' : ''}>← Previous</a><a class="small-button" href="#/block/${encodeURIComponent(height + 1)}">Next →</a></div></div>`;
      const details = `<article class="panel result-card"><dl class="detail-list">
        ${detailRow('Block hash', `<span class="copy-inline"><span>${escapeHtml(block.hash)}</span>${copyButton(block.hash, 'Copy block hash')}</span>`, true)}
        ${detailRow('Previous block', previousLink, true)}
        ${detailRow('Timestamp', `${escapeHtml(fullTime(block.time))} <span class="muted-value">(${escapeHtml(timeAgo(block.time))})</span>`)}
        ${detailRow('Miner', `<a class="mono" href="#/address/${encodeURIComponent(String(block.coinbase.miner_address || ''))}">${escapeHtml(String(block.coinbase.miner_address || 'Unknown'))}</a>`, true)}
        ${detailRow('Block reward', rewardText)}
        ${block.coinbase.memo ? detailRow('Coinbase memo', escapeHtml(block.coinbase.memo)) : ''}
        ${detailRow('Difficulty bits', `0x${Number(block.bits).toString(16).padStart(8, '0')}`, true)}
        ${detailRow('Nonce', escapeHtml(block.nonce))}
        ${detailRow('Merkle root', escapeHtml(block.merkle), true)}
        ${detailRow('Transactions', formatInteger(block.transactions.length))}
      </dl></article>`;
      const txSection = renderTransactions(block.transactions);
      resultRoot.innerHTML = `<div class="breadcrumbs"><a href="#/">Overview</a><span class="breadcrumb-separator">/</span><span>Block ${formatInteger(height)}</span></div>${header}${details}${txSection}`;
    } catch (error) {
      showError('Block not found', error.message || 'Check the block height or hash and try again.', token);
    }
  }

  function outputStatus(output) {
    const pending = output?.kind?.Pending;
    if (pending) {
      const refund = pending.refund_address ? ` · refund ${short(pending.refund_address, 8)}` : '';
      return `<span class="state-badge pending">Pending transfer${escapeHtml(refund)}</span>`;
    }
    return '<span class="state-badge">Standard output</span>';
  }

  function renderTransactions(transactions) {
    if (!transactions.length) return '<article class="panel result-card"><h2 class="detail-section-title">Transactions</h2><p class="result-subtitle">This block contains no transactions other than its mining reward.</p></article>';
    const cards = transactions.map((transaction, index) => {
      const outputs = Array.isArray(transaction.outputs) ? transaction.outputs : [];
      const sender = transaction.sender_pubkey ? bytesToHex(transaction.sender_pubkey) : '';
      const outputRows = outputs.length ? outputs.map((output) => {
        const recipient = String(output.recipient_address || 'Unknown');
        return `<tr><td><a class="mono" href="#/address/${encodeURIComponent(recipient)}">${escapeHtml(short(recipient, 13))}</a></td><td>${escapeHtml(formatAmount(output.amount_atomic))} KOV</td><td>${outputStatus(output)}</td></tr>`;
      }).join('') : '<tr><td colspan="3" class="muted-value">No outputs reported.</td></tr>';
      return `<div class="transaction-card"><div class="transaction-meta"><span>Transaction <strong>#${index + 1}</strong></span><span>${formatInteger((transaction.inputs || []).length)} input(s)</span><span>Fee <strong>${escapeHtml(formatAmount(transaction.fee_atomic))} KOV</strong></span>${sender ? `<span>Signer <strong class="mono">${escapeHtml(short(sender, 8))}</strong></span>` : ''}</div><div class="table-wrap"><table class="outputs-table"><thead><tr><th>RECIPIENT</th><th>AMOUNT</th><th>TYPE</th></tr></thead><tbody>${outputRows}</tbody></table></div></div>`;
    }).join('');
    return `<article class="panel result-card"><h2 class="detail-section-title">Transactions <span class="muted-value">(${formatInteger(transactions.length)})</span></h2><div class="transactions-list">${cards}</div></article>`;
  }

  async function renderAddress(address, token) {
    resultRoot.innerHTML = '<article class="panel loading-state"><span class="loading-pulse"></span>Loading address details…</article>';
    try {
      const result = await rpc('getutxos', [address]);
      if (token !== routeId) return;
      const utxos = Array.isArray(result.utxos) ? result.utxos : [];
      let spendable = 0n;
      let pending = 0n;
      let locked = 0n;
      let refundable = 0n;
      for (const output of utxos) {
        const amount = asBigInt(output.amount_atomic);
        if (output.role === 'refund') refundable += amount;
        else if (output.spendable) spendable += amount;
        else if (output.pending_phase) pending += amount;
        else locked += amount;
      }
      const total = spendable + pending + locked;
      const rows = [...utxos].sort((a, b) => Number(b.created_height) - Number(a.created_height)).slice(0, 100).map((output) => {
        let status;
        if (output.role === 'refund') status = '<span class="state-badge pending">Refund if not accepted</span>';
        else if (output.pending_phase) status = `<span class="state-badge pending">Pending: ${escapeHtml(output.pending_phase)} · ${formatInteger(output.blocks_left_in_phase)} blocks left</span>`;
        else if (output.spendable) status = '<span class="state-badge">Spendable</span>';
        else if (output.is_coinbase) status = '<span class="state-badge neutral">Mining reward · maturing</span>';
        else status = '<span class="state-badge neutral">Locked or in mempool</span>';
        return `<tr><td><a href="#/block/${encodeURIComponent(Number(output.created_height))}">${formatInteger(output.created_height)}</a></td><td>${escapeHtml(formatAmount(output.amount_atomic))} KOV</td><td>${status}</td></tr>`;
      }).join('');
      const addressHeader = `<div class="breadcrumbs"><a href="#/">Overview</a><span class="breadcrumb-separator">/</span><span>Address</span></div><div class="result-title-row"><div><div class="section-kicker">ADDRESS LOOKUP</div><h1>Address details</h1><p class="result-subtitle">Current unspent outputs associated with this public address.</p></div><div class="result-actions">${copyButton(address, 'Copy address')}<a class="small-button" href="#/">← Back to overview</a></div></div>`;
      const card = `<article class="panel result-card"><div class="copy-inline"><span class="mono hash-value">${escapeHtml(address)}</span>${copyButton(address, 'Copy address')}</div><div class="address-summary"><div class="address-stat"><span>Balance</span><strong>${escapeHtml(formatAmount(total))}</strong></div><div class="address-stat"><span>Spendable</span><strong>${escapeHtml(formatAmount(spendable))}</strong></div><div class="address-stat"><span>Pending / locked</span><strong>${escapeHtml(formatAmount(pending + locked))}</strong></div>${refundable ? `<div class="address-stat"><span>Refundable to this address</span><strong>${escapeHtml(formatAmount(refundable))}</strong></div>` : ''}</div></article>`;
      const table = `<article class="panel result-card"><h2 class="detail-section-title">Unspent outputs <span class="muted-value">(${formatInteger(utxos.length)})</span></h2><div class="table-wrap" role="region" aria-label="Unspent outputs" tabindex="0"><table class="outputs-table"><thead><tr><th>CREATED IN BLOCK</th><th>AMOUNT</th><th>STATUS</th></tr></thead><tbody>${rows || '<tr><td colspan="3" class="muted-value">No unspent outputs found.</td></tr>'}</tbody></table></div><p class="address-disclaimer">Kovium is transparent. This view shows current unspent outputs; full address history is not indexed by this explorer.</p></article>`;
      resultRoot.innerHTML = `${addressHeader}${card}${table}`;
    } catch (error) {
      showError('Address lookup failed', error.message || 'Check that the address is valid and try again.', token);
    }
  }

  function setActiveNav(isHome) {
    overviewNav?.classList.toggle('is-active', isHome);
    latestNav?.classList.remove('is-active');
    if (isHome) overviewNav?.setAttribute('aria-current', 'page');
    else overviewNav?.removeAttribute('aria-current');
  }

  function setView(isHome) {
    for (const selector of HOME_PARTS) {
      const element = $(selector);
      if (element) element.hidden = !isHome;
    }
    resultRoot.hidden = isHome;
    setActiveNav(isHome);
  }

  async function goHome(token, shouldScroll = false) {
    setView(true);
    if (shouldScroll) {
      window.setTimeout(() => {
        const target = $('#latest-blocks');
        target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 40);
    }
    await loadOverview(token);
    if (token === routeId) {
      window.clearInterval(refreshTimer);
      refreshTimer = window.setInterval(() => {
        if (location.hash === '' || location.hash === '#/' || location.hash === '#latest-blocks') loadOverview(routeId);
      }, REFRESH_MS);
    }
  }

  function route() {
    window.clearInterval(refreshTimer);
    const token = ++routeId;
    const rawHash = location.hash || '#/';
    const isLatestAnchor = rawHash === '#latest-blocks';
    let path;
    try { path = decodeURIComponent(rawHash.replace(/^#\/?/, '')); }
    catch { path = ''; }
    const parts = path.split('/');
    window.scrollTo(0, 0);

    if (parts[0] === 'block' && parts[1]) {
      setView(false);
      renderBlock(parts[1], token);
      return;
    }
    if (parts[0] === 'address' && parts[1]) {
      setView(false);
      renderAddress(parts.slice(1).join('/'), token);
      return;
    }
    setView(true);
    goHome(token, isLatestAnchor);
  }

  $('#search-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const input = $('#search-query');
    const query = input.value.trim();
    if (!query) {
      input.focus();
      showToast('Enter a block height, block hash, or Kovium address.');
      return;
    }
    if (/^\d+$/.test(query)) location.hash = `#/block/${encodeURIComponent(query)}`;
    else if (/^[0-9a-fA-F]{64}$/.test(query)) location.hash = `#/block/${encodeURIComponent(query.toLowerCase())}`;
    else if (/^kov1[a-zA-Z0-9]+$/.test(query)) location.hash = `#/address/${encodeURIComponent(query)}`;
    else showToast('Enter a block height, a 64-character hash, or an address beginning with kov1.');
    input.value = '';
  });

  document.addEventListener('click', async (event) => {
    const copy = event.target.closest('[data-copy]');
    if (copy) {
      const text = copy.getAttribute('data-copy') || '';
      try {
        await navigator.clipboard.writeText(text);
        showToast('Copied to clipboard.');
      } catch {
        const field = document.createElement('textarea');
        field.value = text;
        field.setAttribute('readonly', '');
        field.style.position = 'fixed';
        field.style.opacity = '0';
        document.body.append(field);
        field.select();
        const copied = document.execCommand('copy');
        field.remove();
        showToast(copied ? 'Copied to clipboard.' : 'Could not copy. Select and copy the text instead.');
      }
      return;
    }
    if (event.target.closest('[data-action="retry-home"]')) loadOverview(routeId);
  });

  window.addEventListener('hashchange', route);
  route();
})();
