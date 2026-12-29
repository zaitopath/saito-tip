const ModTemplate = require('../../lib/templates/modtemplate');

//
// Tip: send SAITO straight to the author of a RedSquare post, or to anyone
// from their profile.
//
// Wallet to wallet: this module never holds money. It sends a normal SAITO
// payment and tags it with the post it was for.
//
// Where it shows up:
//   - "Send a tip" in a post's ... menu       (hook: redsquare-tweet-menu)
//   - "Tip" link on other people's profiles   (hook: redsquare-profile)
//   - "💰 tipped" on posts this browser has seen tips for (local ledger)
//
// Amounts shown after a tip confirms are always read from the payment itself
// (the transaction's outputs), never from the message the sender attached.
//
// Notes on the Saito behaviour this file relies on are in tip-plan/LOG.md
// (Phase 2), with file:line references.
//

const REQUEST = 'tip';
const NOLAN_PER_SAITO = 100000000n;
const QUICK_AMOUNTS = ['1', '10', '100'];
const MAX_LEDGER_ENTRIES = 2000;
const DIALOG_ID = 'tip-dialog';
const STYLE_ID = 'tip-style';

// Saito public keys are base58 (33-byte compressed keys, about 44 characters).
const KEY_RE = /^[1-9A-HJ-NP-Za-km-z]{40,50}$/;

class Tip extends ModTemplate {
  constructor(app) {
    super(app);
    this.app = app;
    this.name = 'Tip';
    this.slug = 'tip';
    this.appname = 'Tip';
    this.description = 'Tip the author of any RedSquare post in SAITO, wallet to wallet';
    this.categories = 'Social Utilities';
    this.class = 'utility';
    this.icon_fa = 'fa-solid fa-coins';
    this.sending = false;
    this.dialog_close = null;
    this.badge_scan_queued = false;
  }

  async initialize(app) {
    await super.initialize(app);
    if (!this.app.BROWSER || typeof document === 'undefined') return;

    this.injectStyle();
    this.watchPage();
    this.listenForProfileTipClicks();

    // A profile "Tip" link that was opened as a real page load (fallback).
    try {
      const url = new URL(window.location.href);
      const key = url.searchParams.get('tip_to');
      if (key !== null) {
        url.searchParams.delete('tip_to');
        window.history.replaceState(window.history.state, '', url.toString());
        if (KEY_RE.test(key)) {
          setTimeout(() => this.sendTip({ author: key, post: '' }), 1500);
        }
      }
    } catch (_) {
      // never let a bad URL break page load
    }
  }

  myKey() {
    return this.publicKey || this.app.wallet?.publicKey || '';
  }

  ///////////////////////
  // Hooks (respondTo) //
  ///////////////////////

  respondTo(type, obj = null) {
    if (!this.app.BROWSER) return null;

    if (type === 'redsquare-tweet-menu') {
      const tweet = obj?.tweet || {};
      const author = String(tweet.publicKey || obj?.transaction?.from?.[0]?.publicKey || '');
      const post = String(obj?.source_tx_sig || tweet.signature || '');
      // No tipping yourself, and nothing to tip without an author and a post.
      if (!KEY_RE.test(author) || author === this.myKey() || !post) return null;
      return {
        id: 'tip-send',
        text: 'Send a tip',
        icon: 'fa-coins', // the menu template adds "fa-solid" itself
        callback: () => this.sendTip({ author, post })
      };
    }

    if (type === 'redsquare-profile') {
      // This hook only accepts links. The click is caught in
      // listenForProfileTipClicks() before RedSquare navigates; if that ever
      // fails, the ?tip_to= page load in initialize() opens the same dialog.
      const key = String(obj?.publicKey || '').trim();
      if (!KEY_RE.test(key) || key === this.myKey()) return null;
      try {
        const url = new URL(window.location.href);
        url.hash = '';
        url.searchParams.set('tip_to', key);
        return { text: 'Tip', link: url.toString() };
      } catch (_) {
        return null;
      }
    }

    return null;
  }

  listenForProfileTipClicks() {
    document.addEventListener(
      'click',
      (e) => {
        const a = e.target?.closest?.('a[data-profile-ext][href*="tip_to="]');
        if (!a) return;
        let key = '';
        try {
          const url = new URL(a.href);
          if (url.host !== window.location.host) return;
          key = url.searchParams.get('tip_to') || '';
        } catch (_) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        if (KEY_RE.test(key)) this.sendTip({ author: key, post: '' });
      },
      true // capture: runs before RedSquare's own click handler
    );
  }

  ////////////////
  // Send a tip //
  ////////////////

  async sendTip({ author = '', post = '' } = {}) {
    // Double taps and a second menu click both land here: only one at a time.
    if (this.sending) return;
    if (document.getElementById(DIALOG_ID) || document.getElementById('saito-alert')) return;
    this.sending = true;

    let created = false;
    try {
      author = String(author);
      post = String(post || '');
      if (!KEY_RE.test(author)) return;
      if (author === this.myKey()) {
        this.notice("You can't tip yourself.");
        return;
      }

      const fee = this.toBigInt(this.app.wallet.default_fee);
      const name = this.nameFor(author);

      const amount = await this.pickAmount({ name, fee });
      if (amount === null) return; // closed or cancelled: nothing sent

      // Check again right before paying: the balance may have changed.
      const balance = await this.balance();
      if (balance < amount + fee) {
        this.notice(`Not enough SAITO. You have ${this.formatSaito(balance)}.`);
        return;
      }

      let tx;
      try {
        tx = await this.app.wallet.createUnsignedTransaction(author, amount, fee);
        created = true;
      } catch (err) {
        // The wallet throws plain strings here, not Error objects.
        const text = String(err?.message || err || '');
        if (/insufficient SAITO balance/i.test(text)) {
          this.notice('Not enough spendable SAITO right now. Try again in a minute.');
          return;
        }
        if (/invalid public key/i.test(text)) {
          this.notice("That person's account address doesn't look right. Nothing was sent.");
          return;
        }
        throw err;
      }

      tx.msg = { module: this.name, request: REQUEST, post, to: author };
      // Make sure the sender also sees the confirmation (no-op if already there).
      tx.addTo(this.myKey());
      await tx.sign();
      if (!tx.signature) throw new Error('Tip could not be signed');
      await this.app.network.propagateTransaction(tx);

      siteMessage(`Tip of ${this.formatSaito(amount)} SAITO sent to ${name}`, 4000);
    } catch (err) {
      console.error('[Tip] send failed', err);
      this.notice(
        created
          ? "The tip didn't go through, and nothing was sent. If your balance looks low, reload the page."
          : "The tip didn't go through. Nothing was sent."
      );
    } finally {
      this.sending = false;
    }
  }

  //
  // Amount picker. Resolves to an amount in nolan (BigInt), or null if the
  // person cancels, taps outside, presses Escape, or the dialog disappears.
  //
  pickAmount({ name, fee }) {
    return new Promise((resolve) => {
      const wrap = document.createElement('div');
      wrap.id = DIALOG_ID;
      wrap.className = 'tip-shim';
      wrap.innerHTML = `
        <div class="tip-box saito-overlay-panel compact" role="dialog" aria-modal="true" aria-labelledby="tip-title">
          <div class="tip-title" id="tip-title"></div>
          <div class="tip-sub">It goes straight to them and can't be undone.</div>
          <div class="tip-amounts" role="group" aria-label="Amount">
            ${QUICK_AMOUNTS.map(
              (a) =>
                `<button type="button" class="saito-button-secondary tip-amt" data-amt="${a}" aria-pressed="false">${a}</button>`
            ).join('')}
            <button type="button" class="saito-button-secondary tip-amt" data-amt="other" aria-pressed="false">Other</button>
          </div>
          <input type="text" class="saito-input tip-custom" inputmode="decimal" autocomplete="off"
                 placeholder="How much SAITO?" aria-label="Amount in SAITO" hidden />
          <div class="tip-info"></div>
          <div class="tip-error" role="alert"></div>
          <div class="tip-buttons">
            <button type="button" class="saito-button-secondary tip-cancel">Cancel</button>
            <button type="button" class="saito-button-primary tip-go" disabled>Send tip</button>
          </div>
        </div>`;
      document.body.appendChild(wrap);

      const $ = (sel) => wrap.querySelector(sel);
      const info = $('.tip-info');
      const error = $('.tip-error');
      const custom = $('.tip-custom');
      const go = $('.tip-go');
      $('.tip-title').textContent = `Send a tip to ${name}`; // textContent: names are never HTML

      let picked = ''; // text of the chosen amount
      let balance = null;
      let done = false;

      const onKey = (e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          finish(null);
        } else if (e.key === 'Enter' && !go.disabled && document.activeElement === custom) {
          e.preventDefault();
          go.click();
        }
      };

      const finish = (value) => {
        if (done) return;
        done = true;
        this.dialog_close = null;
        document.removeEventListener('keydown', onKey, true);
        wrap.remove();
        resolve(value);
      };
      this.dialog_close = () => finish(null); // used if the page removes the dialog

      const showInfo = () => {
        const parts = [];
        if (balance !== null) parts.push(`You have ${this.formatSaito(balance)} SAITO.`);
        if (fee > 0n) parts.push(`Network fee: ${this.formatSaito(fee)} SAITO.`);
        info.textContent = parts.join(' ');
      };

      // Returns the amount in nolan, or null (and shows why, if asked).
      const check = (showErrors) => {
        const parsed = this.parseSaito(picked);
        let message = parsed.error || '';
        if (!message && balance !== null && balance < parsed.nolan + fee) {
          message = `That's more than you have (${this.formatSaito(balance)} SAITO).`;
        }
        error.textContent = showErrors ? message : '';
        go.disabled = !!message;
        go.textContent = message ? 'Send tip' : `Send ${this.formatSaito(parsed.nolan)} SAITO`;
        return message ? null : parsed.nolan;
      };

      wrap.querySelectorAll('.tip-amt').forEach((btn) => {
        btn.addEventListener('click', () => {
          wrap.querySelectorAll('.tip-amt').forEach((b) => {
            b.classList.toggle('tip-picked', b === btn);
            b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
          });
          if (btn.dataset.amt === 'other') {
            custom.hidden = false;
            custom.focus();
            picked = custom.value;
            check(custom.value.trim() !== '');
          } else {
            custom.hidden = true;
            picked = btn.dataset.amt;
            check(true);
          }
        });
      });

      custom.addEventListener('input', () => {
        picked = custom.value;
        check(custom.value.trim() !== '');
      });

      go.addEventListener('click', async () => {
        if (go.disabled || done) return;
        go.disabled = true; // stops a double tap on Send
        balance = await this.balance();
        if (done) return;
        showInfo();
        const nolan = check(true);
        if (nolan !== null) finish(nolan);
      });

      $('.tip-cancel').addEventListener('click', () => finish(null));
      wrap.addEventListener('click', (e) => {
        if (e.target === wrap) finish(null); // tap outside the box
      });
      document.addEventListener('keydown', onKey, true);

      showInfo();
      this.balance().then((b) => {
        if (done) return;
        balance = b;
        showInfo();
        if (picked) check(true);
      });
      $('.tip-amt').focus();
    });
  }

  ///////////////////////////////
  // Confirmed tips (on chain) //
  ///////////////////////////////

  async onConfirmation(blk, tx, conf) {
    if (!this.app.BROWSER || Number(conf) !== 0) return;
    let msg;
    try {
      msg = tx.returnMessage();
    } catch (_) {
      return;
    }
    if (msg?.module !== this.name || msg?.request !== REQUEST) return;
    if (typeof msg.to !== 'string' || !KEY_RE.test(msg.to)) return;
    const post = typeof msg.post === 'string' && msg.post.length <= 256 ? msg.post : '';

    const me = this.myKey();
    const sender = tx.from?.[0]?.publicKey;
    if (!sender || sender === msg.to) return; // self-tips never count
    if (sender !== me && msg.to !== me) return; // not ours

    // The real amount: what the outputs actually pay the named person.
    let paid = 0n;
    try {
      for (const slip of tx.to || []) {
        if (slip.publicKey === msg.to) paid += BigInt(slip.amount);
      }
    } catch (_) {
      return;
    }
    if (paid <= 0n) return;

    // A block delivered twice (or a reload replaying it) must never count twice.
    const ledger = this.ledger();
    if (!tx.signature || ledger.seen[tx.signature]) return;
    const now = Date.now();
    ledger.seen[tx.signature] = now;
    if (post) {
      const entry = ledger.posts[post] || { n: 0, nolan: '0', ts: 0 };
      entry.n = Number(entry.n || 0) + 1;
      entry.nolan = (this.toBigInt(entry.nolan) + paid).toString();
      entry.ts = now;
      ledger.posts[post] = entry;
    }
    this.trimLedger(ledger);
    await this.app.storage.saveOptions();
    this.queueBadgeScan();

    const amount = this.formatSaito(paid);
    if (msg.to === me) {
      siteMessage(`💰 ${this.nameFor(sender)} tipped you ${amount} SAITO`, 6000);
    } else {
      siteMessage(`Your tip of ${amount} SAITO went through`, 3000);
    }
  }

  ///////////////////////////
  // Local ledger + badges //
  ///////////////////////////

  //
  // Tips this browser has seen confirmed (sent or received).
  //   seen:  { [tx signature]: time }  stops double counting
  //   posts: { [post signature]: { n, nolan, ts } }
  //
  ledger() {
    const o = this.app.options;
    if (!o.tip || typeof o.tip !== 'object') o.tip = {};
    if (!o.tip.seen || typeof o.tip.seen !== 'object') o.tip.seen = {};
    if (!o.tip.posts || typeof o.tip.posts !== 'object') o.tip.posts = {};
    // v1 stored posts as plain nolan strings; convert them.
    for (const [sig, v] of Object.entries(o.tip.posts)) {
      if (typeof v === 'string') o.tip.posts[sig] = { n: 1, nolan: v, ts: 0 };
    }
    return o.tip;
  }

  trimLedger(ledger) {
    for (const key of ['seen', 'posts']) {
      const entries = Object.entries(ledger[key]);
      if (entries.length <= MAX_LEDGER_ENTRIES) continue;
      const ts = (v) => (typeof v === 'number' ? v : Number(v?.ts || 0));
      entries.sort((a, b) => ts(b[1]) - ts(a[1]));
      ledger[key] = Object.fromEntries(entries.slice(0, MAX_LEDGER_ENTRIES));
    }
  }

  // RedSquare has no hook for drawing on a post, so watch the page and add a
  // small "💰 tipped" label to the footer of posts in the ledger.
  watchPage() {
    if (typeof MutationObserver === 'undefined' || !document.body) return;
    const observer = new MutationObserver(() => {
      if (this.dialog_close && !document.getElementById(DIALOG_ID)) this.dialog_close();
      this.queueBadgeScan();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    this.queueBadgeScan();
  }

  queueBadgeScan() {
    if (this.badge_scan_queued || typeof requestAnimationFrame === 'undefined') return;
    this.badge_scan_queued = true;
    requestAnimationFrame(() => {
      this.badge_scan_queued = false;
      this.drawBadges();
    });
  }

  drawBadges() {
    const posts = this.app.options?.tip?.posts;
    if (!posts) return;
    for (const article of document.querySelectorAll('article[data-id]')) {
      const entry = posts[article.dataset.id];
      if (!entry) continue;
      const controls = article.querySelector(':scope > .content > .footer > .controls');
      if (!controls) continue;
      const n = Number(entry.n || 1);
      const title = `${n} tip${n === 1 ? '' : 's'} seen here, ${this.formatSaito(
        this.toBigInt(entry.nolan)
      )} SAITO in total`;
      // A later tip on the same post updates the existing label (title only:
      // the observer watches childList, so this can't loop).
      const existing = controls.querySelector(':scope > .tip-badge');
      if (existing) {
        if (existing.title !== title) existing.title = title;
        continue;
      }
      const badge = document.createElement('span');
      badge.className = 'tip-badge';
      badge.textContent = '💰 tipped';
      badge.title = title;
      controls.appendChild(badge);
    }
  }

  injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      .tip-shim { position: fixed; inset: 0; z-index: 100000; display: flex;
        align-items: flex-start; justify-content: center; padding: 1rem;
        background: rgba(0,0,0,0.5); box-sizing: border-box; }
      .tip-box { width: min(100%, 24rem); margin-top: 1rem; padding: 1.25rem;
        display: flex; flex-direction: column; gap: 0.75rem; box-sizing: border-box; }
      .tip-title { font-size: 1.15rem; font-weight: 600; overflow-wrap: anywhere; }
      .tip-sub, .tip-info { font-size: 0.9rem; opacity: 0.8; }
      .tip-amounts { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 0.5rem; }
      /* px, not rem: Saito shrinks the root font on phones. #tip-dialog prefix
         outranks Saito's button min-width/width rules. */
      #tip-dialog .tip-amounts button { width: 100%; min-width: 0; max-width: none; min-height: 44px;
        margin: 0; padding: 0 4px; font-size: 16px; box-sizing: border-box; }
      #tip-dialog .tip-amounts button.tip-picked { outline: 2px solid currentColor; outline-offset: 1px; font-weight: 700; }
      #tip-dialog .tip-custom { width: 100%; min-height: 44px; box-sizing: border-box; font-size: 16px; }
      .tip-error { font-size: 0.9rem; font-weight: 600; }
      .tip-error:empty { display: none; }
      .tip-buttons { display: flex; gap: 0.5rem; }
      #tip-dialog .tip-buttons button { flex: 1 1 0; width: auto; min-width: 0; max-width: none; min-height: 44px;
        margin: 0; padding: 8px; font-size: 16px; white-space: normal; line-height: 1.2; box-sizing: border-box; }
      .tip-badge { font-size: 0.8rem; opacity: 0.85; white-space: nowrap; align-self: center; }
    `;
    document.head.appendChild(style);
  }

  /////////////
  // Helpers //
  /////////////

  // Text like "1", "0.5" or "2,25" -> { nolan } or { error } in plain words.
  // Exact: never goes through floating point.
  parseSaito(input) {
    let text = String(input ?? '').trim();
    if (!text) return { error: 'Pick an amount.' };
    if (/^-/.test(text)) return { error: 'The amount has to be more than zero.' };
    if (!text.includes('.') && (text.match(/,/g) || []).length === 1) text = text.replace(',', '.');
    if (/^\d*\.\d{9,}$/.test(text)) return { error: 'Use at most 8 digits after the dot.' };
    const m = text.match(/^(\d{0,12})(?:\.(\d{1,8}))?$/);
    if (!m || (m[1] === '' && m[2] === undefined)) {
      return { error: 'Enter a number, like 1 or 0.5.' };
    }
    const nolan = BigInt(m[1] || '0') * NOLAN_PER_SAITO + BigInt((m[2] || '').padEnd(8, '0'));
    if (nolan <= 0n) return { error: 'The amount has to be more than zero.' };
    return { nolan };
  }

  // Nolan (BigInt) -> "1", "0.5", "1234.00000001". Exact.
  formatSaito(nolan) {
    const n = this.toBigInt(nolan);
    const sign = n < 0n ? '-' : '';
    const abs = n < 0n ? -n : n;
    const whole = abs / NOLAN_PER_SAITO;
    const frac = (abs % NOLAN_PER_SAITO).toString().padStart(8, '0').replace(/0+$/, '');
    return sign + whole.toString() + (frac ? '.' + frac : '');
  }

  toBigInt(value) {
    try {
      if (typeof value === 'bigint') return value;
      if (value === null || value === undefined || value === '') return 0n;
      return BigInt(value);
    } catch (_) {
      return 0n;
    }
  }

  async balance() {
    try {
      return this.toBigInt(await this.app.wallet.getBalance('SAITO'));
    } catch (err) {
      console.warn('[Tip] could not read balance', err);
      return 0n;
    }
  }

  nameFor(key) {
    try {
      const name = this.app.keychain?.returnUsername?.(key);
      if (name && name !== key) return name;
    } catch (_) {
      // fall through
    }
    return key.slice(0, 8) + '…';
  }

  // salert gives up at once if another alert is already open, so fall back
  // to a site message rather than showing nothing.
  notice(text) {
    if (typeof salert === 'function' && !document.getElementById('saito-alert')) {
      salert(text);
    } else if (typeof siteMessage === 'function') {
      siteMessage(text, 5000);
    }
  }
}

module.exports = Tip;
