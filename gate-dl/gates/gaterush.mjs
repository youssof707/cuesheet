// Gaterush download gate (gaterush.me/<slug>).
//
// How the page works (verified 2026-12-02 on gaterush.me/xoc6w2):
// - window.__GATE__ = { slug, authUrl, hasDownloadFile, rewardIsLink, steps:[{id, allowSkip, data}] }.
//   Step ids: email, soundcloud, instagram, spotify. One step is shown at a time in .step.
// - soundcloud: input#commentInput is REQUIRED when enableScComment (clicking Connect with it empty
//   just flashes the input, nothing else happens). button.btn-soundcloud[data-go] POSTs
//   /save-comment/:slug, then opens a popup to /auth/soundcloud?slug=… -> secure.soundcloud.com/authorize
//   (button #submit_approval "Allow", same as Droploud). Gaterush then does follow/like/repost/comment
//   itself over OAuth, so the core skips its own comment (postsComment). The callback posts
//   {type:'sc-auth'} back to the opener and the next step shows.
// - instagram / spotify: unverifiable follow steps. Instagram: .list-btn per account ("Follow" opens
//   a profile popup, then the same button turns into "Done" after a 5s timer). Spotify: [data-open]
//   then [data-confirm]. After the last confirm: POST /gate-step/:slug {stepId}.
// - steps with allowSkip render button.skip[data-skip].
// - finish: #download gets class "ready"; clicking it fetches /download/:slug (a[download]).
// - email step: not handled yet; fails loudly.

import { COMMENT_PHRASES } from '../config.mjs';

export default {
  name: 'gaterush',
  postsComment: true,
  match: url => /(^|\.)gaterush\.me$/i.test(new URL(url).hostname) && /^\/[A-Za-z0-9_-]+\/?$/.test(new URL(url).pathname),

  async run({ browser, page, url, step, fail, CODES, sleep, browserDownload }) {
    step('gaterush: open gate');
    await page.goto(url);
    const gate = await page.waitFor(() => window.__GATE__ && document.querySelector('.step') ? window.__GATE__ : null, { label: 'window.__GATE__ and a rendered .step' });
    if (!gate.hasDownloadFile && !gate.rewardIsLink) fail(CODES.GATE_FAILED, 'Gaterush gate has no download file', { gate });
    if (gate.rewardIsLink) fail(CODES.GATE_CHANGED, 'Gaterush reward is an external link, not a file; handle it (follow the /download redirect to the real host)', { gate });

    // Current step = which control is in the single .step.
    const current = () => page.eval(() => {
      const s = document.querySelector('.step:not(.leaving)');
      if (!s) return { kind: 'none' };
      const vis = el => !!el && !!el.offsetParent;
      if (document.querySelector('#download.ready')) return { kind: 'final' };
      if (vis(s.querySelector('[data-go]'))) return { kind: 'soundcloud', comment: !!s.querySelector('#commentInput') };
      const listBtn = [...s.querySelectorAll('.list-btn')].find(b => !b.classList.contains('done'));
      if (listBtn) return { kind: 'list', disabled: listBtn.disabled, waiting: listBtn.classList.contains('waiting'), label: listBtn.innerText.trim() };
      const open = s.querySelector('[data-open]:not(.done)');
      if (open) return { kind: 'pair-open' };
      const conf = s.querySelector('[data-confirm]:not(.done)');
      if (conf) return { kind: 'pair-confirm', disabled: conf.disabled };
      if (vis(s.querySelector('input[type=email], #emailInput'))) return { kind: 'email' };
      return { kind: 'unknown', text: s.innerText.slice(0, 300) };
    });

    const seen = [];
    for (let i = 0; i < 30; i++) {
      const s = await current();
      seen.push(s);
      if (s.kind === 'final') break;
      if (seen.length >= 6 && seen.slice(-6).every(x => JSON.stringify(x) === JSON.stringify(s)))
        fail(CODES.GATE_CHANGED, `Gaterush step did not advance (${s.kind})`, { state: s, history: seen.slice(-8) });

      if (s.kind === 'soundcloud') {
        step('gaterush: comment + connect SoundCloud');
        if (s.comment) {
          await page.click('#commentInput');
          await page.eval(() => { document.getElementById('commentInput').value = ''; });
          await page.type(COMMENT_PHRASES[Math.floor(Math.random() * COMMENT_PHRASES.length)]);
        }
        await page.click('.step [data-go]');
        step('gaterush: authorize SoundCloud');
        const end = Date.now() + 60000;
        let allowed = false;
        while (Date.now() < end) {
          const now = await current();
          if (now.kind !== 'soundcloud') break;
          const auth = (await browser.pageTargets()).find(t => t.url.includes('secure.soundcloud.com/authorize'));
          if (auth && !allowed) {
            const p = await browser.attach(auth.targetId);
            const ok = await p.eval(() => !!document.querySelector('#submit_approval')).catch(() => false);
            if (ok) { await p.click('#submit_approval'); allowed = true; }
          }
          await sleep(700);
        }
        if ((await current()).kind === 'soundcloud')
          fail(CODES.GATE_CHANGED, 'still on "Connect SoundCloud" 60s after clicking Connect (OAuth popup not found/handled)', { targets: (await browser.pageTargets()).map(t => t.url) });
        await browser.closePopups();
        continue;
      }
      if (s.kind === 'list') {
        if (s.waiting || s.disabled) { await sleep(1000); continue; }
        step(`gaterush: follow-step button "${s.label}"`);
        await page.click('.step .list-btn:not(.done)');
        await sleep(1500); await browser.closePopups();
        continue;
      }
      if (s.kind === 'pair-open') { step('gaterush: open follow target'); await page.click('.step [data-open]:not(.done)'); await sleep(1500); await browser.closePopups(); continue; }
      if (s.kind === 'pair-confirm') { if (s.disabled) { await sleep(1000); continue; } step('gaterush: confirm follow'); await page.click('.step [data-confirm]:not(.done)'); await sleep(1500); continue; }
      if (s.kind === 'email') fail(CODES.GATE_FAILED, 'Gaterush requires an email; not handled yet (use config.GATE_EMAIL once set)', { state: s });
      if (s.kind === 'unknown' || s.kind === 'none') {
        if (seen.length >= 3 && seen.slice(-3).every(x => x.kind === s.kind)) fail(CODES.GATE_CHANGED, `unknown Gaterush step: ${s.text || s.kind}`, { state: s });
        await sleep(1000); continue;
      }
    }
    if ((await current()).kind !== 'final') fail(CODES.GATE_CHANGED, 'never reached the unlocked #download button', { history: seen.slice(-8) });

    step('gaterush: download');
    const { file } = await browserDownload(() => page.click('#download.ready'));
    return { file };
  },
};
