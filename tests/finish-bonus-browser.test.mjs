import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const browser = process.env.WARBUDDY_TEST_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const source = name => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8');

test('the live Warbuddy render puts the next bonus beside usable finishing controls and clears it when the chain changes', { skip: !existsSync(browser) }, () => {
  const userscript = source('userscript.js');
  const bootstrap = userscript.indexOf('  registerMenuCommand("Warbuddy: show tools"');
  assert.ok(bootstrap > 0);
  // Run the real render against a local page. Substitute the attack URL and
  // supply a saved session in place of the normal remote login and socket.
  const localScript = userscript.slice(0, bootstrap).replaceAll('window.location.href', 'fixtureUrl');
  const html = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <main id="mainContainer">
      <div class="dialogWrapper___fixture"><h3>You defeated Player</h3>
        <div class="dialogButtons___fixture"><button><span>Leave</span></button><button>Mug</button><button>Hospitalize</button></div>
      </div>
    </main><pre id="results"></pre>
    <script>
      const fixtureUrl = 'https://www.torn.com/page.php?sid=attack&user2ID=42';
      const results = {}, requests = [];
      function unexpected() { requests.push('unexpected request'); throw new Error('network disabled'); }
      globalThis.fetch = globalThis.GM_xmlhttpRequest = unexpected;
      globalThis.WebSocket = function () { unexpected(); };
      globalThis.GM_getValue = (key, fallback) => key === 'warbuddy_api_key' ? 'fixture' : fallback;
      globalThis.GM_setValue = () => {};
      Object.defineProperty(document, 'visibilityState', { value: 'visible' });
    </script>
    <script>${source('core.cjs')}</script><script>${source('war-alerts.cjs')}</script>
    <script>${localScript}
      window.addEventListener('click', guardFinishClick, true);
      globalThis.fixture = { state, render, alertSettings };
    })();</script>
    <script>
    try {
      const {state,render,alertSettings} = fixture;
      const now = Date.now(), iso = t => new Date(t).toISOString();
      const score = { factionId: '10', opponentFactionId: '20', start: iso(now - 60000),
        chain: 99, chain_timer: iso(now + 180000), updated_at: iso(now - 500) };
      Object.assign(state, { active: true, token: 'fixture', phase: 'fallback', attackTargetId: 42,
        session: { factionId: '10', playerId: '7', access: 'war_companion' }, settings: { enabled: true },
        nowMs: now, lastLiveDataAt: now, clockReady: true, clockAnchorServerMs: now,
        clockAnchorMonotonicMs: performance.now() });
      state.scores.set('10', score);
      function setRoster(id) {
        state.rosterDataAt.set('20', now);
        state.rosters.set('20', { fullRoster: true, version: 2, sampledAt: now - 500, members: [{ member_id: id, faction_id: '20' }] });
      }
      const banner = () => document.querySelector('#warbuddy-finish-bonus');
      const allow = () => banner()?.querySelector('button');
      let group = document.querySelector('.dialogButtons___fixture');
      let clicks = 0;
      document.addEventListener('click', e => { if (group.contains(e.target)) clicks++; });
      const nativeButtons = [...group.children];
      setRoster(42); render();
      results.warText = banner()?.innerText;
      results.adjacent = banner()?.nextElementSibling === group;
      results.buttonsPreserved = nativeButtons.every((b,i) => group.children[i] === b && !b.disabled);
      nativeButtons.forEach(button => button.click());
      results.warPassed = clicks === 3 && !allow();
      group.replaceWith(group.cloneNode(true)); group = document.querySelector('.dialogButtons___fixture');
      setRoster(53); render();
      results.outsideText = banner()?.innerText;
      results.unique = document.querySelectorAll('#warbuddy-finish-bonus').length === 1 && banner()?.nextElementSibling === group;
      results.fits = banner().getBoundingClientRect().right <= innerWidth && banner().scrollWidth <= banner().clientWidth;
      for (const button of group.querySelectorAll('button')) button.click();
      const leave = () => group.querySelector('span').click();
      leave();
      results.blocked = clicks === 3 && document.activeElement === allow() && allow().textContent === 'Allow one finish';
      const rowTop = group.getBoundingClientRect().top;
      allow().click(); render();
      results.stable = group.getBoundingClientRect().top === rowTop;
      results.noAutoClick = clicks === 3 && allow().textContent === 'Cancel';
      allow().click(); leave();
      results.cancelled = clicks === 3;
      allow().click(); leave(); leave();
      results.oneClickOnly = clicks === 4;
      allow().click(); state.finishPermission.until = now - 1; leave();
      results.expiry = clicks === 4;
      allow().click();
      group.replaceWith(group.cloneNode(true)); group = document.querySelector('.dialogButtons___fixture');
      render(); leave();
      results.replacement = clicks === 4 && !state.finishPermission;
      alertSettings.confirmOutsideBonus = false; render(); leave();
      results.warningsOnly = clicks === 5 && !allow() && banner().classList.contains('urgent');
      alertSettings.confirmOutsideBonus = true; render();
      setRoster(42); leave();
      results.rosterChangeBeforeRender = clicks === 6;
      setRoster(53); score.chain = 100; leave();
      results.bonusTakenBeforeRender = clicks === 7;
      score.chain = 249; leave();
      results.bonusArrivedBeforeRender = clicks === 7 && !!allow();
      score.updated_at = iso(now - 60000); leave();
      results.stalePassed = clicks === 8;
      score.updated_at = iso(now);
      state.rosters.clear(); render(); results.unknownText = banner()?.innerText;
      leave(); results.unverifiedPassed = clicks === 9 && !allow();
      score.chain = 250; render(); results.milestonePassed = !banner();
      setRoster(53); score.chain = 495; render(); leave();
      results.earlyWarning = clicks === 10 && !allow() && banner().textContent.includes('5 hits');
      score.chain = 499; score.updated_at = iso(now - 60000); render(); results.staleCleared = !banner();
      score.updated_at = iso(now); setRoster(42); render(); results.at500 = banner()?.innerText;
      group.remove(); render(); results.noResultBanner = !banner();
      results.requests = requests.length;
    } catch (err) { results.error = String(err?.stack || err); }
    document.querySelector('#results').textContent = JSON.stringify(results);
    </script>`;
  const dir = mkdtempSync(join(tmpdir(), 'warbuddy-finish-bonus-'));
  try {
    const file = join(dir, 'attack.html');
    writeFileSync(file, html);
    for (const size of ['390,760', '1440,900']) {
      const result = spawnSync(browser, ['--headless', '--disable-gpu', '--no-first-run',
        '--disable-background-networking', '--window-size=' + size, '--dump-dom',
        '--user-data-dir=' + join(dir, 'profile'), pathToFileURL(file).href], { encoding: 'utf8', timeout: 25_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
      assert.equal(result.status, 0, result.error?.message || result.stderr);
      const raw = result.stdout.match(/<pre id="results">([^<]+)<\/pre>/)?.[1];
      assert.ok(raw, 'the local browser reported no results');
      const details = JSON.parse(raw);
      assert.ifError(details.error);
      assert.match(details.warText, /next hit is bonus #100/i);
      assert.match(details.warText, /this is a war target/i);
      assert.match(details.outsideText, /outside|non-war/i);
      assert.match(details.unknownText, /check.*faction|unverified/i);
      assert.match(details.at500, /next hit is bonus #500/i);
      for (const check of ['adjacent', 'buttonsPreserved', 'unique', 'milestonePassed', 'staleCleared', 'noResultBanner',
        'fits', 'stable', 'warPassed', 'blocked', 'noAutoClick', 'cancelled', 'oneClickOnly', 'expiry', 'replacement', 'warningsOnly',
        'rosterChangeBeforeRender', 'bonusTakenBeforeRender', 'bonusArrivedBeforeRender', 'stalePassed', 'unverifiedPassed', 'earlyWarning']) {
        assert.equal(details[check], true, check);
      }
      assert.equal(details.requests, 0);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
